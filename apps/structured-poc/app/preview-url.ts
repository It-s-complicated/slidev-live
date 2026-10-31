export function previewUrlFor(editorUrl: string, slide: number): string {
  const url = new URL(`/${slide}`, editorUrl);
  url.port = '3041';
  return url.href;
}
