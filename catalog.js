export const PRODUCTS = [
  { id: 'milk', name: 'Nandini Toned Milk', brand: 'Nandini', unit: '500 ml', price: 27, emoji: '🥛', keywords: ['milk', 'doodh'] },
  { id: 'curd', name: 'Nandini Curd', brand: 'Nandini', unit: '500 g', price: 35, emoji: '🥣', keywords: ['curd', 'yogurt', 'dahi'] },
  { id: 'rice', name: 'Sona Masoori Rice', brand: 'Local staple', unit: '1 kg', price: 72, emoji: '🍚', keywords: ['rice', 'chawal', 'sona masoori'] },
  { id: 'toor', name: 'Toor Dal', brand: 'Tata Sampann', unit: '500 g', price: 82, emoji: '🫘', keywords: ['dal', 'toor', 'lentil', 'pigeon pea'] },
  { id: 'oil', name: 'Sunflower Oil', brand: 'Fortune', unit: '1 L', price: 145, emoji: '🫗', keywords: ['oil', 'cooking oil', 'sunflower'] },
  { id: 'atta', name: 'Whole Wheat Atta', brand: 'Aashirvaad', unit: '1 kg', price: 58, emoji: '🌾', keywords: ['atta', 'wheat flour', 'flour'] },
  { id: 'onion', name: 'Onion', brand: 'Fresh produce', unit: '500 g', price: 22, emoji: '🧅', keywords: ['onion', 'onions', 'pyaaz'] },
  { id: 'tomato', name: 'Tomato', brand: 'Fresh produce', unit: '500 g', price: 24, emoji: '🍅', keywords: ['tomato', 'tomatoes'] },
  { id: 'potato', name: 'Potato', brand: 'Fresh produce', unit: '500 g', price: 20, emoji: '🥔', keywords: ['potato', 'potatoes', 'aloo'] },
  { id: 'banana', name: 'Banana', brand: 'Fresh produce', unit: '6 pcs', price: 42, emoji: '🍌', keywords: ['banana', 'bananas', 'kela'] },
  { id: 'dosa', name: 'Dosa Batter', brand: 'iD Fresh', unit: '1 kg', price: 95, emoji: '🥞', keywords: ['dosa batter', 'batter'] },
  { id: 'urad', name: 'Urad Dal', brand: 'Tata Sampann', unit: '500 g', price: 78, emoji: '⚪', keywords: ['urad', 'urad dal'] },
  { id: 'salt', name: 'Iodised Salt', brand: 'Tata Salt', unit: '1 kg', price: 28, emoji: '🧂', keywords: ['salt', 'namak'] },
  { id: 'sugar', name: 'Sugar', brand: 'Madhur', unit: '1 kg', price: 48, emoji: '🍬', keywords: ['sugar', 'cheeni'] },
  { id: 'coffee', name: 'Filter Coffee', brand: 'Cothas', unit: '200 g', price: 115, emoji: '☕', keywords: ['coffee', 'filter coffee'] },
  { id: 'bread', name: 'White Bread', brand: 'Modern', unit: '400 g', price: 38, emoji: '🍞', keywords: ['bread'] }
];

export const PRODUCT_MAP = new Map(PRODUCTS.map((p) => [p.id, p]));
