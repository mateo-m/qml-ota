import { getContext, hasContext, setContext } from "svelte";

/** A button under the steps of a tray. */
export type Action = { readonly label: string; readonly onclick: () => unknown };

/** The form of a step has its button under the step too. */
export type Submit = {
  readonly id: string;
  readonly label: string;
  /** The label while the server works. */
  readonly sending: string;
  readonly tone: "primary" | "danger";
  readonly isSending: boolean;
};

type Step = {
  readonly title: string;
  readonly onback: (() => unknown) | undefined;
  readonly main: Action | undefined;
  readonly other: Action | undefined;
};

/** The step that a tray shows. The tray draws its title and its buttons, and they stay there for the next step. */
class Steps {
  current = $state.raw<Step>();
  submit = $state.raw<Submit>();

  /** The side that the next step comes from: 1 is the end side, and -1 the start side. */
  side = 1;

  show(step: Step) {
    this.side = this.current?.onback && !step.onback ? -1 : 1;
    this.current = step;
    this.submit = undefined;
  }
}

const KEY = Symbol("steps");

export const createSteps = () => setContext(KEY, new Steps());

/** `undefined` outside a tray. */
export const getSteps = () => (hasContext(KEY) ? getContext<Steps>(KEY) : undefined);
