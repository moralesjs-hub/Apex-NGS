/** "Amon-Ra St. Brown" is St. Brown and "Marvin Harrison Jr." is Harrison. In its own file, so that a page can use it without waiting for the 3D library. */
export function lastName(name: string) {
  const words = name.trim().split(/\s+/).filter((word, i) => i === 0 || !/^(jr|sr|ii|iii|iv|v)\.?$/i.test(word));
  return words.slice(1).join(" ") || name;
}
