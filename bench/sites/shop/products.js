// Fixture data for the bench shop. Plain script, no build step.
window.PRODUCTS = [
  { id: 'kb-1', name: 'Atlas mechanical keyboard', category: 'Keyboards', price: 89.0, rating: 4.4 },
  { id: 'kb-2', name: 'Nimbus mechanical keyboard', category: 'Keyboards', price: 64.5, rating: 4.1 },
  { id: 'kb-3', name: 'Orion low-profile keyboard', category: 'Keyboards', price: 119.0, rating: 4.7 },
  { id: 'ms-1', name: 'Comet wireless mouse', category: 'Mice', price: 29.9, rating: 4.0 },
  { id: 'ms-2', name: 'Pulsar ergonomic mouse', category: 'Mice', price: 49.0, rating: 4.6 },
  { id: 'lp-1', name: 'Lumen desk lamp', category: 'Lighting', price: 39.0, rating: 4.3 },
];
window.euro = (n) => '€' + n.toFixed(2);
window.cart = {
  read: () => JSON.parse(localStorage.getItem('cart') || '[]'),
  add: (id) => localStorage.setItem('cart', JSON.stringify([...window.cart.read(), id])),
};
