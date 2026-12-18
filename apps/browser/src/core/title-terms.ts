export const words = (text: string) =>
  text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

export function oneEdit(left: string, right: string) {
  if (Math.abs(left.length - right.length) > 1) return false;
  if (left.length > right.length) return oneEdit(right, left);
  let changes = 0;
  for (let i = 0, j = 0; i < left.length; i++, j++) {
    if (left[i] === right[j]) continue;
    if (++changes > 1) return false;
    if (left.length !== right.length) i--;
  }
  return true;
}
