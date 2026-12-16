/** Message rows are in vertical order. Read only logarithmically many layouts. */
export function findLastMessageBefore(elements: ArrayLike<HTMLElement>, bottom: number): HTMLElement | null {
  let low = 0;
  let high = elements.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (elements[middle].getBoundingClientRect().top < bottom) low = middle + 1;
    else high = middle;
  }
  return low > 0 ? elements[low - 1] : null;
}
