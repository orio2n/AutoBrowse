// Fixture data for the bench library. Plain script, no build step.
window.BOOKS = [
  { id: 'b1', title: 'The Glass Harbour', author: 'Mara Ellison', year: 2011, shelf: 'Novels', copies: 2 },
  { id: 'b2', title: 'Salt and Signal', author: 'Mara Ellison', year: 1998, shelf: 'Novels', copies: 0 },
  { id: 'b3', title: 'Northern Lines', author: 'Mara Ellison', year: 2019, shelf: 'Novels', copies: 1 },
  { id: 'b4', title: 'A Field Guide to Moss', author: 'Tomas Reuter', year: 2004, shelf: 'Nature', copies: 3 },
  { id: 'b5', title: 'Rivers at Night', author: 'Tomas Reuter', year: 2016, shelf: 'Nature', copies: 1 },
  { id: 'b6', title: 'Bread by Hand', author: 'Ines Okafor', year: 2020, shelf: 'Cooking', copies: 2 },
];
window.store = {
  read: (key, fallback) => JSON.parse(localStorage.getItem(key) || JSON.stringify(fallback)),
  write: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
};
