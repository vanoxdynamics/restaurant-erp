/** A row of QR modules ("0011...") as runs of one colour, so a code is drawn with a few hundred views instead of thousands. */
export function qrRuns(row: string): { dark: boolean; length: number }[] {
  return (row.match(/0+|1+/g) ?? []).map((run) => ({ dark: run[0] === '1', length: run.length }));
}
