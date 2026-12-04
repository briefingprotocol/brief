// Markdown files are bundled as text by build.mjs.
declare module "*.md" {
  const text: string;
  export default text;
}
