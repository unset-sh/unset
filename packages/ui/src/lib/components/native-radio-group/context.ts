import { createContext } from "svelte";

export type RadioGroupState = {
	readonly name: string | undefined;
	readonly required: boolean;
	readonly disabled: boolean;
	value: string;
};

export const [getRadioGroup, setRadioGroup] = createContext<RadioGroupState>();
