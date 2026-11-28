// Shrinks one line of text until all of it fits where it is.
export function createFitter(element, size) {
  let fitted = null;
  return {
    // key: anything that changes when the text or the room for it does. Call
    // once the text is in place and showing.
    fit(key) {
      if (key === fitted) return;
      element.style.fontSize = `${size}px`;
      const { clientWidth: room, scrollWidth: wide } = element;
      if (!room) return; // not laid out yet: try again next time
      fitted = key;
      // Text width goes with its size; a little under, for rounding.
      if (wide > room) element.style.fontSize = `${Math.floor(size * (room / wide) * 98) / 100}px`;
    },
  };
}
