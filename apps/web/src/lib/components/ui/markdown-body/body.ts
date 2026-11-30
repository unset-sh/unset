/** What a text card passes to the markdown body. The editor's toolbar and handle stay in the editor folder. */
export type MarkdownBodyProps = {
  value?: string;
  images?: readonly unknown[];
  placeholder?: string;
  readonly?: boolean;
};
