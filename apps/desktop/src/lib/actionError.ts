/** The error's own message, or a fallback that names the action. */
export function actionError(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}
