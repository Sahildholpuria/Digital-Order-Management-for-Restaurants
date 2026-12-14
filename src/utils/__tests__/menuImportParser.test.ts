import { describe, it, expect } from 'vitest';
import {
  parseSmartMenuText,
  parseDelimitedMenu,
  inferDietaryType,
  buildMenuImportPayload,
  SAMPLE_SMART_MENU_TEXT,
  SAMPLE_MENU_CSV,
} from '../menuImportParser';
import { FoodItem, MenuCategory } from '../../types';

describe('menuImportParser', () => {
  it('infers dietary types safely without misclassifying eggless as egg', () => {
    expect(inferDietaryType('', 'Butter Chicken')).toBe('non_veg');
    expect(inferDietaryType('', 'Masala Omelette')).toBe('egg');
    expect(inferDietaryType('', 'Eggless Chocolate Truffle Cake')).toBe('veg');
    expect(inferDietaryType('non-veg', 'Special Platter')).toBe('non_veg');
  });

  it('parses Smart Menu Text with headers, tags, descriptions, and Half/Full portions', () => {
    const rows = parseSmartMenuText(SAMPLE_SMART_MENU_TEXT);
    expect(rows).toHaveLength(10);

    const paneer = rows.find(r => r.name === 'Paneer Tikka');
    expect(paneer).toBeDefined();
    expect(paneer?.categoryName).toBe('Starters');
    expect(paneer?.price).toBe(240);
    expect(paneer?.dietaryType).toBe('veg');
    expect(paneer?.description).toContain('Chargrilled cottage cheese');

    const butterChicken = rows.find(r => r.name === 'Butter Chicken');
    expect(butterChicken).toBeDefined();
    expect(butterChicken?.categoryName).toBe('Main Course');
    expect(butterChicken?.dietaryType).toBe('non_veg');
    expect(butterChicken?.halfPrice).toBe(280);
    expect(butterChicken?.fullPrice).toBe(460);
    expect(butterChicken?.price).toBe(460);

    const eggPakora = rows.find(r => r.name === 'Egg Pakora');
    expect(eggPakora?.dietaryType).toBe('egg');
  });

  it('parses slash prices like 140/240 as Half and Full portions', () => {
    const rows = parseSmartMenuText(`## Curries\nDal Tadka - 140/240 [veg]`);
    expect(rows).toHaveLength(1);
    expect(rows[0].halfPrice).toBe(140);
    expect(rows[0].fullPrice).toBe(240);
    expect(rows[0].price).toBe(240);
  });

  it('parses pipe-delimited rows cleanly', () => {
    const rows = parseSmartMenuText(
      `Chinese | Veg Hakka Noodles | 180 | veg | Wok tossed noodles\nChinese | Chicken Chilli | 260 | non-veg | Spicy dry`
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      categoryName: 'Chinese',
      name: 'Veg Hakka Noodles',
      price: 180,
      dietaryType: 'veg',
      description: 'Wok tossed noodles',
    });
    expect(rows[1].dietaryType).toBe('non_veg');
  });

  it('parses CSV with headers and quoted fields', () => {
    const csv = `${SAMPLE_MENU_CSV}\nDesserts,"Chocolate, Brownie with Ice Cream",190,veg,,,10,yes,"Warm fudge brownie, served with vanilla scoop"`;
    const rows = parseDelimitedMenu(csv);
    expect(rows).toHaveLength(7);
    const brownie = rows[6];
    expect(brownie.name).toBe('Chocolate, Brownie with Ice Cream');
    expect(brownie.description).toBe('Warm fudge brownie, served with vanilla scoop');
    expect(brownie.isPopular).toBe(true);
  });

  it('parses headerless 2-column Excel/TSV pastes with fallback category', () => {
    const tsv = `Masala Dosa\t120\nIdli Sambar\t80`;
    const rows = parseDelimitedMenu(tsv, 'South Indian');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ categoryName: 'South Indian', name: 'Masala Dosa', price: 120 });
  });

  it('builds deduplicated payload, reuses existing categories, and respects skip vs update duplicate modes', () => {
    const existingCats: MenuCategory[] = [
      { id: 'cat-1', name: 'Starters', order: 1, createdAt: '2026-01-01T00:00:00Z' },
    ];
    const existingItems: FoodItem[] = [
      {
        id: 'item-1',
        name: 'Paneer Tikka',
        price: 200,
        image: 'custom.jpg',
        description: '',
        categoryId: 'cat-1',
        isVeg: true,
        preparationTime: 15,
        isAvailable: true,
        isPopular: false,
        isRecommended: false,
        spicyLevel: 0,
        discountPercentage: 0,
        updatedAt: '2026-01-01T00:00:00Z',
      },
    ];

    const parsed = parseSmartMenuText(`## Starters
Paneer Tikka - 250 [veg]
Chicken Tikka - 290 [non-veg]
Chicken Tikka - 290 [non-veg]

## Breads
Butter Naan - 55`);

    const skippedPayload = buildMenuImportPayload(parsed, existingCats, existingItems, 'skip');
    expect(skippedPayload.newCategoryCount).toBe(1); // Only Breads; Starters reused
    expect(skippedPayload.createdItemCount).toBe(2); // Chicken Tikka + Butter Naan
    expect(skippedPayload.skippedDuplicateCount).toBe(2); // Existing Paneer Tikka + duplicate Chicken Tikka
    expect(skippedPayload.itemsToSave.find(i => i.name === 'Chicken Tikka')?.categoryId).toBe('cat-1');

    const updatePayload = buildMenuImportPayload(parsed, existingCats, existingItems, 'update');
    expect(updatePayload.updatedItemCount).toBe(1);
    const updatedPaneer = updatePayload.itemsToSave.find(i => i.id === 'item-1');
    expect(updatedPaneer?.price).toBe(250);
    expect(updatedPaneer?.image).toBe('custom.jpg'); // preserves existing photo
  });
});
