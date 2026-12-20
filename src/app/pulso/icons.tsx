const paths = {
  repeat: 'M3 11V8A3 3 0 0 1 6 5H20M16 1L20 5L16 9M21 13V16A3 3 0 0 1 18 19H4M8 15L4 19L8 23',
  upload: 'M12 16V3M6 9L12 3L18 9M3 15V20H21V15',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12A3 3 0 1 1 9 12A3 3 0 0 1 15 12',
  off: 'M3 3L21 21M10 5Q17 4 22 12L19 16M5 8L2 12Q8 21 16 18',
  prev: 'm14 6-6 6 6 6',
  next: 'm10 6 6 6-6 6',
  close: 'M6 6L18 18M6 18L18 6',
  arrow: 'M3 12H20M14 6L20 12 14 18',
  up: 'M5 19L19 5M6 5H19V18',
  in: 'M19 5L5 19M5 6V19H18',
  line: 'M2 17L9 10L13 14L22 5M16 5H22V11',
  home: 'M3 10L12 3L21 10V21H15V14H9V21H3Z',
  list: 'M3 6H21M3 12H21M3 18H15',
  bank: 'M2 9L12 3L22 9ZM5 12V18M12 12V18M19 12V18M2 21H22',
  meal: 'M4 3V9Q7 13 10 9V3M7 3V21M18 3Q13 7 15 14H18M18 3V21',
  market: 'M3 8H21L19 20H5ZM7 8L10 3M17 8L14 3M10 13V16M14 13V16',
  bus: 'M5 4Q12 2 19 4V18H5ZM5 12H19M7 18V21M17 18V21M8 15H9M15 15H16',
  bag: 'M4 8H20L21 21H3ZM9 10V6A3 3 0 0 1 15 6V10',
  music:
    'M10 18V6L20 4V16M10 18A3 3 0 1 1 4 18A3 3 0 0 1 10 18M20 16A3 3 0 1 1 14 16A3 3 0 1 1 20 16',
  swap: 'M3 8H20L15 3M21 16H4L9 21',
  bars: 'M4 20V12M10 20V4M16 20V9M22 20V15',
  curve: 'M2 17C6 17 6 6 10 6S14 16 17 16S20 10 22 8',
  search: 'M17 17L22 22M19 11A8 8 0 1 1 3 11A8 8 0 1 1 19 11',
};

export type Icon = keyof typeof paths;
export function icon(name: Icon, size = 18) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export const brand = (
  <div className="brand">
    <svg className="sign" width="35" height="35" viewBox="0 0 36 36" aria-hidden="true">
      <g fill="currentColor" transform="skewX(-11)">
        <rect x="5" y="13" width="5.6" height="13" rx="2.8" />
        <rect x="13" y="6" width="5.6" height="25" rx="2.8" />
        <rect x="21" y="2" width="5.6" height="25" rx="2.8" />
        <rect x="29" y="10" width="5.6" height="12" rx="2.8" />
      </g>
    </svg>
    Pulso
  </div>
);
