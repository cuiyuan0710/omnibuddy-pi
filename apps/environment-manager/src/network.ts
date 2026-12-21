import { BlockList } from "node:net";
import type Docker from "dockerode";

const owner = "omnibuddy.network-environment";
const projectLabel = "com.docker.compose.project";
const serviceLabel = "com.docker.compose.service";
const privateRanges = new BlockList();
privateRanges.addSubnet("10.0.0.0", 8);
privateRanges.addSubnet("172.16.0.0", 12);
privateRanges.addSubnet("192.168.0.0", 16);

export function environmentNetworks(docker: Docker, manager: Docker.ContainerInspectInfo) {
  const project = manager.Config.Labels[projectLabel];
  if (!project) throw new Error("Missing Compose project label on environment-manager");
  const controlAddress = manager.NetworkSettings.Networks[`${project}_control`]?.IPAddress;
  if (!controlAddress) throw new Error("Missing Compose control network on environment-manager");
  const name = (id: string) => `${project}-${id}`;

  async function inspect(id: string) {
    try {
      const info = await docker.getNetwork(name(id)).inspect();
      if (info.Labels?.[owner] !== id || info.Labels["omnibuddy.project"] !== project
        || info.Driver !== "bridge" || info.EnableIPv6 || info.Internal) {
        throw new Error(`Unexpected network configuration for ${id}`);
      }
      return info;
    } catch (error) {
      if ((error as { statusCode?: number }).statusCode === 404) return undefined;
      throw error;
    }
  }

  async function peers() {
    const services = await docker.listContainers({ filters: {
      label: [`${projectLabel}=${project}`],
    } });
    return [manager.Id, ...["apisix", "consul"].map((service) => {
      const matches = services.filter((item) => item.Labels[serviceLabel] === service);
      if (matches.length !== 1) throw new Error(`Expected one running ${project}/${service} container`);
      return matches[0].Id;
    })];
  }

  // Compose can replace any of the three peers independently of the Agent.
  // Only the three infrastructure peers and this environment may share the bridge.
  async function ensure(id: string, agentId?: string) {
    let info = await inspect(id);
    if (!info) {
      await docker.createNetwork({
        Name: name(id), Driver: "bridge", CheckDuplicate: true, EnableIPv6: false,
        Labels: { [owner]: id, "omnibuddy.project": project },
      });
      info = await inspect(id);
      if (!info) throw new Error(`Network creation failed for ${id}`);
    }
    // The Agent's egress policy denies RFC 1918. Reject custom public pools.
    const subnet = info.IPAM?.Config?.[0]?.Subnet?.split("/");
    if (!subnet || info.IPAM?.Config?.length !== 1 || !privateRanges.check(subnet[0]) || Number(subnet[1]) < 16) {
      throw new Error("Agent bridge requires a private IPv4 subnet (/16 or smaller)");
    }
    const attached = info.Containers ?? {};
    const allowed = await peers();
    if (Object.keys(attached).some((key) => key !== agentId && !allowed.includes(key))) {
      throw new Error(`Unexpected container on the isolated network for ${id}`);
    }
    for (const Container of allowed) {
      if (!attached[Container]) await docker.getNetwork(info.Id).connect({ Container });
    }
  }

  async function remove(id: string) {
    const info = await inspect(id);
    if (!info) return;
    const network = docker.getNetwork(info.Id);
    const allowed = await peers();
    for (const Container of Object.keys(info.Containers ?? {})) {
      if (!allowed.includes(Container)) throw new Error(`Unexpected network member for ${id}`);
      await network.disconnect({ Container });
    }
    await network.remove();
  }
  return { name, ensure, remove, controlAddress };
}
