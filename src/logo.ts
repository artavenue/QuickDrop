/** The QuickDrop drop. Two sizes, because the face needs bolder strokes when it is small. */
const BODY =
  "M24 2.5C25 2.5 25.9 3 26.5 3.8C31 10 40 20.5 40 30C40 39 32.8 46 24 46C15.2 46 8 39 8 30C8 20.5 17 10 21.5 3.8C22.1 3 23 2.5 24 2.5Z";

function drop(id: string, face: string): string {
  return `<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><defs><linearGradient id="${id}" x1="16" y1="4" x2="32" y2="46" gradientUnits="userSpaceOnUse"><stop stop-color="#8fd8ff"/><stop offset="1" stop-color="#2f7df6"/></linearGradient></defs><path d="${BODY}" fill="url(#${id})"/>${face}</svg>`;
}

export const DROP_SMALL = drop(
  "qd-drop-s",
  `<path d="M14.5 27C15.2 22.5 17.8 18.5 20.3 15.2" stroke="#fff" stroke-opacity=".75" stroke-width="3" stroke-linecap="round"/><circle cx="18.3" cy="30.5" r="2.7" fill="#10264f"/><circle cx="29.7" cy="30.5" r="2.7" fill="#10264f"/><path d="M20.5 35.8C22.2 38.2 25.8 38.2 27.5 35.8" stroke="#10264f" stroke-width="2.4" stroke-linecap="round"/><circle cx="14" cy="35" r="2" fill="#ff9ccb" fill-opacity=".85"/><circle cx="34" cy="35" r="2" fill="#ff9ccb" fill-opacity=".85"/>`
);

export const DROP_LARGE = drop(
  "qd-drop-l",
  `<path d="M13.4 27.4C14 23 16.6 18.8 19.4 15" stroke="#fff" stroke-opacity=".8" stroke-width="2.6" stroke-linecap="round"/><circle cx="18" cy="30.2" r="2.7" fill="#0e2350"/><circle cx="30" cy="30.2" r="2.7" fill="#0e2350"/><circle cx="18.9" cy="29.2" r=".9" fill="#fff"/><circle cx="30.9" cy="29.2" r=".9" fill="#fff"/><path d="M20.8 35.4C22.4 37.7 25.6 37.7 27.2 35.4" stroke="#0e2350" stroke-width="1.9" stroke-linecap="round"/><ellipse cx="13.9" cy="35" rx="2.4" ry="1.7" fill="#ff9ccb" fill-opacity=".9"/><ellipse cx="34.1" cy="35" rx="2.4" ry="1.7" fill="#ff9ccb" fill-opacity=".9"/>`
);
