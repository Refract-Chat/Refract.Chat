declare module "punycode.js" {
  const punycode: { toASCII(input: string): string; toUnicode(input: string): string };
  export default punycode;
}
