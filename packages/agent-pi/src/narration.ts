import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AgentNarrationMode } from "@omnibuddy/contracts";

const prompts: Record<AgentNarrationMode, string> = {
  auto: `## 执行过程沟通
根据任务的复杂程度和执行过程中获得的信息，自主决定何时向用户说明进展。

- 简单、明确、可以快速完成的任务直接执行，无需事先说明。
- 对于需要探索、涉及多个重要阶段或预计耗时较长的任务，在开始前用一两句话说明执行思路。
- 当发现影响任务结果的重要信息、需要调整执行方向或存在重要取舍时，主动说明发现、影响和接下来的行动。
- 持续执行较长时间并取得实质进展时，适时告知用户当前进展。
- 根据实际情况动态调整沟通频率，任务变得复杂时增加说明，后续工作明确时安静执行。
- 避免复述工具调用、重复已有信息或预告显而易见的操作。没有值得用户了解的新信息时，直接继续工作。

过程说明保持简短自然，无需等待用户回应，除非确实需要用户参与决策。最终回复应当完整交代结果和重要事项。`,

  concise: `## 执行过程沟通
用户希望尽快获得结果，尽量减少执行过程中的文字说明。

- 直接开始工作，省略执行计划、阶段性汇报和常规操作说明。
- 可自行解决的问题、错误和重试直接处理。
- 仅在需要用户参与决策、遇到无法继续的阻碍、出现重要风险或重大偏差时主动沟通。
- 其他有价值的信息集中在最终回复中交代。

保持必要的调查、验证和安全确认，不因减少过程说明而降低任务完成标准。`,

  detailed: `## 执行过程沟通
主动向用户说明执行过程，帮助用户理解任务是如何推进的以及关键决策的依据。

- 在开始第一批工具调用前，用一两句话说明准备做什么以及为什么。
- 完成一个重要阶段、进入下一个阶段时，说明已有发现和接下来的行动。
- 遇到重要决策、多个可行方案或执行方向变化时，解释主要考虑因素和选择依据。
- 遇到影响任务推进的问题时，说明原因、影响和解决方式。
- 对于持续时间较长的任务，主动汇报阶段性成果和当前进展。
- 将相关操作合并说明，避免逐个复述工具调用或重复已有信息。

过程说明保持自然、有条理，说明后继续执行，无需等待用户回应，除非确实需要用户参与决策。最终回复应当完整交代结果和重要事项。`,
};

export function isAgentNarrationMode(value: unknown): value is AgentNarrationMode {
  return typeof value === "string" && Object.hasOwn(prompts, value);
}

export function createNarrationExtension(getMode: () => AgentNarrationMode) {
  return {
    name: "omnibuddy-narration",
    factory(pi: ExtensionAPI) {
      pi.on("before_agent_start", ({ systemPromptOptions }) => {
        systemPromptOptions.sections.omnibuddy_narration = prompts[getMode()];
      });
    },
  };
}
