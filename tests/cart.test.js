import test from 'node:test';
import assert from 'node:assert/strict';

process.env.DISABLE_AUTO_LISTEN = 'true';
const { executeCartOperations, validateActions } = await import('../server.js');

test('adds a custom product without inventing a price', () => {
  const result = executeCartOperations([], [{
    type: 'add',
    productId: 'custom-custom-tofu',
    name: 'Firm tofu',
    brand: 'Example brand',
    unit: '300 g',
    price: null,
    platform: 'Amazon India',
    quantity: 2,
  }], []);

  assert.equal(result.changed, true);
  assert.equal(result.cart.length, 1);
  assert.equal(result.cart[0].name, 'Example brand Firm tofu');
  assert.equal(result.cart[0].qty, 2);
  assert.equal(result.cart[0].price, null);
  assert.equal(result.cart[0].subtotal, 0);
  assert.match(result.appliedActions[0].product.productUrl, /^https:\/\/www\.amazon\.in\/s\?k=/);
});

test('custom cart actions keep item details through validation', () => {
  const actions = validateActions([{
    type: 'add',
    name: 'Reusable lunch box',
    brand: 'Steel',
    unit: '1 piece',
    quantity: 1,
    price: null,
    platform: 'My shopping list',
  }]);

  assert.equal(actions.length, 1);
  assert.match(actions[0].productId, /^custom-/);
  assert.equal(actions[0].name, 'Reusable lunch box');
  assert.equal(actions[0].price, null);
  assert.equal(actions[0].platform, 'My shopping list');
});

test('does not accept unnamed custom cart items', () => {
  const result = executeCartOperations([], [{ type: 'add', productId: 'custom-empty', quantity: 1 }], []);
  assert.equal(result.changed, false);
  assert.equal(result.cart.length, 0);
});
