/** Error text from a rejected IPC call, without Electron's prefix. */
export function readable(error: unknown): string {
  return String(error).replace(
    /^Error: (Error invoking remote method '[^']+': )?(\w*Error: )?/,
    '',
  );
}
