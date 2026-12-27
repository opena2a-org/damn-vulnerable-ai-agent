/**
 * ANSI color only for a terminal, and never when NO_COLOR is set
 * (https://no-color.org). Piped or redirected output stays plain text.
 */
export function colorEnabled(stream = process.stdout, env = process.env) {
  return Boolean(stream.isTTY) && !env.NO_COLOR;
}
