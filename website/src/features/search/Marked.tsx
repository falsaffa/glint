import { Mark } from '@mantine/core';

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Text with the pieces that matched marked, wherever they are. */
export function Marked({ text, pieces }: { text: string; pieces: string[] }) {
  if (pieces.length === 0) {
    return text;
  }
  // The longest first, so that "Revenue" isn't marked only as far as "Rev". A
  // single letter only matches the start of a word.
  const pattern = [...pieces]
    .sort((a, b) => b.length - a.length)
    .map((piece) => ([...piece].length === 1 ? `(?<![\\p{L}\\p{N}])${escape(piece)}` : escape(piece)))
    .join('|');
  return text.split(new RegExp(`(${pattern})`, 'u')).map((part, index) =>
    // Splitting on a group puts what matched at the odd places.
    index % 2 === 1 ? (
      <Mark key={index} className="glint-search-mark">
        {part}
      </Mark>
    ) : (
      part
    ),
  );
}
