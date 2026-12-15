import { test } from "bun:test";

type Step = { readonly name: string; readonly run: () => Promise<void>; readonly timeout: number };
type AddStep = (name: string, run: () => Promise<void>, timeout?: number) => void;

export function story(name: string, write: (step: AddStep) => void): void {
  const steps: Step[] = [];
  write((stepName, run, timeout = 5_000) => void steps.push({ name: stepName, run, timeout }));
  test(
    name,
    async () => {
      for (const step of steps) {
        try {
          await step.run();
        } catch (error) {
          throw new Error(`${step.name}: ${String(error)}`, { cause: error });
        }
      }
    },
    steps.reduce((total, step) => total + step.timeout, 0),
  );
}
