// Request fields as text. Parsed JSON can hold an object with its own "toString" key, which makes
// String() throw; only strings, numbers and booleans count, anything else is empty.
export const asText = (value) => (typeof value === 'string' ? value
  : typeof value === 'number' || typeof value === 'boolean' ? String(value) : '');
