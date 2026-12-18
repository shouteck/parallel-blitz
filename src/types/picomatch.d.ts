declare module "picomatch" {
  export default function picomatch(
    pattern: string,
    options?: { dot?: boolean },
  ): (value: string) => boolean;
}
