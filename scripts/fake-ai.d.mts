/** what scripts/fake-ai.mjs gives to the tests */
export function startFakeAI(
  port: number,
  o?: { delay?: number },
): {
  /** calls per stage, the delay per stage in milliseconds, and the stages to refuse */
  state: { calls: Record<string, number>; delay: Record<string, number>; fail: Record<string, boolean> };
  close: () => void;
};
