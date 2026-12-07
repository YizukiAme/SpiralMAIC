/** Read the message from either output format of the application logger. */
export function logMessage(line: unknown): string {
  const text = String(line);
  return text.startsWith('{') ? JSON.parse(text).message : text;
}
