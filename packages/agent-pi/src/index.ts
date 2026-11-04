/** Pi SDK host configuration kept out of UI and transport packages. */
export interface PiAgentHostOptions {
  /** Working directory used by the Pi session. */
  cwd: string;
}

/** Session persistence support must be verified before exposing session creation. */
export const PI_AGENT_ADAPTER_STATUS = "session-driver-pending" as const;
