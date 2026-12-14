import { DietaryType, FoodItem, FoodPortion, MenuCategory } from '../types';
import { serializeFoodItemDescription } from '../services/database';

export interface ParsedMenuRow {
  tempId: string;
  categoryName: string;
  name: string;
  price: number;
  halfPrice?: number;
  fullPrice?: number;
  dietaryType: DietaryType;
  description: string;
  preparationTime: number;
  isPopular: boolean;
  spicyLevel: 0 | 1 | 2 | 3;
  discountPercentage: number;
  image?: string;
}

export interface DuplicateHandlingMode {
  mode: 'skip' | 'update';
}

export const DEFAULT_PLACEHOLDER_IMAGE =
  'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?w=500&auto=format&fit=crop&q=60';

export const SAMPLE_SMART_MENU_TEXT = `## Starters
Paneer Tikka - 240 [veg] (Chargrilled cottage cheese cubes marinated in yogurt spices)
Hara Bhara Kabab - 190 [veg] [popular]
Chicken Tikka - 290 [non-veg] [popular]
Egg Pakora - 150 [egg]

## Main Course
Dal Makhani - Half 160 / Full 280 [veg] [popular]
Butter Chicken - Half 280 / Full 460 [non-veg] (Creamy tomato gravy)
Kadai Paneer - 260 [veg]

## Breads & Rice
Butter Naan - 55 [veg]
Garlic Naan - 70 [veg]
Veg Biryani - Half 180 / Full 310 [veg]`;

export const SAMPLE_MENU_CSV = `Category,Name,Price,DietaryType,HalfPrice,FullPrice,PrepTime,Popular,Description
Starters,Paneer Tikka,240,veg,,,15,yes,Chargrilled cottage cheese cubes
Starters,Chicken Tikka,290,non_veg,,,15,yes,Smoky tandoori boneless chicken
Main Course,Dal Makhani,280,veg,160,280,15,yes,Slow cooked creamy black lentils
Main Course,Butter Chicken,460,non_veg,280,460,20,yes,Rich tomato butter gravy
Breads,Butter Naan,55,veg,,,8,no,Soft tandoor flatbread with butter
Beverages,Masala Chai,40,veg,,,5,no,Spiced Indian milk tea`;

export const AI_MENU_EXTRACTOR_PROMPT = `Extract every single food & beverage item from this restaurant menu image/PDF and format it cleanly as plain text so I can bulk-import it into my POS system.

Use this exact structure:
## Category Name
Item Name - Price [veg OR non-veg OR egg] (Short description if visible on menu)

Rules:
1. If an item has Half & Full prices, write: Item Name - Half 180 / Full 320 [veg]
2. Use numbers only for prices (no currency symbol).
3. Include every category and every dish without skipping anything.
4. Keep each dish on a single line. Do not add intro or outro commentary.`;

function createTempId(prefix: string, index: number): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${Date.now()}-${index}-${rand}`;
}

export function inferDietaryType(rawHint: string, dishName: string): DietaryType {
  const normalizedHint = rawHint.toLowerCase().trim();
  if (normalizedHint) {
    if (
      normalizedHint.includes('non_veg') ||
      normalizedHint.includes('non-veg') ||
      normalizedHint.includes('nonveg') ||
      normalizedHint === 'nv'
    ) {
      return 'non_veg';
    }
    if (normalizedHint === 'egg' || normalizedHint.includes('[egg]')) {
      return 'egg';
    }
    if (
      normalizedHint === 'veg' ||
      normalizedHint.includes('[veg]') ||
      normalizedHint === 'vegetarian' ||
      normalizedHint === 'vegan' ||
      normalizedHint === 'jain' ||
      normalizedHint === 'v'
    ) {
      return 'veg';
    }
  }

  const lowerName = dishName.toLowerCase();
  if (
    /\b(chicken|mutton|lamb|fish|prawn|prawns|shrimp|crab|keema|beef|pork|bacon|salami|pepperoni|tuna|salmon|meat|duck|turkey|tandoori leg|seekh|rogan josh)\b/.test(
      lowerName
    )
  ) {
    return 'non_veg';
  }
  if (/\b(egg|eggs|omelette|omelet|bhurji|shakshuka|anda)\b/.test(lowerName) && !/\beggless\b/.test(lowerName)) {
    return 'egg';
  }
  return 'veg';
}

function parsePriceNumber(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/[,₹$]/g, '').replace(/(?:rs\.?|inr|\/-)/gi, '').trim();
  const num = Number(cleaned);
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : 0;
}

function cleanCategoryHeader(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-=*•~_]{2,}\s*/, '')
    .replace(/\s*[-=*~_]{2,}$/, '')
    .replace(/^\[(.*)\]$/, '$1')
    .replace(/:$/, '')
    .trim();
}

function looksLikeCategoryHeader(line: string, nextLine?: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^#{1,6}\s+\S+/.test(trimmed)) return true;
  if (/^[=*~-]{2,}\s*\S+/.test(trimmed)) return true;
  if (/:$/.test(trimmed) && !/\d/.test(trimmed)) return true;

  const hasPrice = /(?:₹|rs\.?|\$|inr)?\s*\d+(?:[.,]\d{1,2})?\s*(?:\/-)?\s*$/i.test(trimmed);
  if (hasPrice || trimmed.includes('|') || trimmed.includes('\t')) return false;

  if (trimmed.length <= 42 && !/\d/.test(trimmed) && nextLine !== undefined) {
    return true;
  }
  return false;
}

function extractInlineTags(text: string): {
  cleaned: string;
  dietaryHint: string;
  isPopular: boolean;
  spicyLevel: 0 | 1 | 2 | 3;
  preparationTime: number;
  description: string;
} {
  let working = text.trim();
  let dietaryHint = '';
  let isPopular = false;
  let spicyLevel: 0 | 1 | 2 | 3 = 0;
  let preparationTime = 15;
  let description = '';

  const bracketMatches = working.match(/\[([^\]]+)\]/g) || [];
  for (const tag of bracketMatches) {
    const inner = tag.slice(1, -1).trim().toLowerCase();
    if (
      ['veg', 'non-veg', 'non_veg', 'nonveg', 'egg', 'nv', 'vegan', 'jain'].includes(inner)
    ) {
      dietaryHint = inner;
    } else if (['popular', 'bestseller', 'best', 'hot', 'top'].includes(inner)) {
      isPopular = true;
    } else if (inner === 'spicy') {
      spicyLevel = 2;
    } else if (inner === 'mild') {
      spicyLevel = 1;
    } else if (inner.includes('extra spicy')) {
      spicyLevel = 3;
    } else {
      const prepMatch = inner.match(/^(\d+)\s*(?:m|min|mins)$/);
      if (prepMatch) preparationTime = Math.max(1, Number(prepMatch[1]));
    }
    working = working.replace(tag, ' ');
  }

  // Extract trailing description in parentheses, but preserve things like (Half / Full) or (4 pcs)
  const descMatch = working.match(/\(([^()]{5,})\)\s*$/);
  if (descMatch && !/\b(half|full|pcs|pieces|\d{2,4})\b/i.test(descMatch[1])) {
    description = descMatch[1].trim();
    working = working.slice(0, descMatch.index).trim();
  }

  return {
    cleaned: working.replace(/\s+/g, ' ').trim(),
    dietaryHint,
    isPopular,
    spicyLevel,
    preparationTime,
    description,
  };
}

/**
 * Parses messy pasted restaurant menus (WhatsApp copy-paste, AI OCR output, markdown, or pipe-separated lines)
 * into editable rows ready for preview and bulk save.
 */
export function parseSmartMenuText(
  rawText: string,
  fallbackCategory = 'Chef Specials'
): ParsedMenuRow[] {
  const lines = rawText.split(/\r?\n/);
  const rows: ParsedMenuRow[] = [];
  let currentCategory = fallbackCategory.trim() || 'Chef Specials';

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i].trim();
    if (!rawLine) continue;

    // Skip decorative separator lines
    if (/^[-=*_•]{3,}$/.test(rawLine)) continue;

    // 1. Pipe-separated structured line: Category | Name | Price | Dietary | Description | Half/Full
    if (rawLine.includes('|')) {
      const parts = rawLine.split('|').map(p => p.trim());
      if (parts.length >= 2) {
        // Skip header line like Category | Name | Price
        if (/^(category|section)$/i.test(parts[0]) && /^(name|item|dish)$/i.test(parts[1])) {
          continue;
        }
        const maybeFirstPrice = parsePriceNumber(parts[1]);
        let cat = currentCategory;
        let name = '';
        let priceRaw = '';
        let dietaryCol = '';
        let descCol = '';
        let portionCol = '';

        if (parts.length >= 3 && maybeFirstPrice === 0 && parsePriceNumber(parts[2]) > 0) {
          cat = parts[0] || currentCategory;
          name = parts[1];
          priceRaw = parts[2];
          dietaryCol = parts[3] || '';
          descCol = parts[4] || '';
          portionCol = parts[5] || '';
        } else {
          name = parts[0];
          priceRaw = parts[1];
          dietaryCol = parts[2] || '';
          descCol = parts[3] || '';
          portionCol = parts[4] || '';
        }

        const price = parsePriceNumber(priceRaw);
        const halfFullMatch = (portionCol || priceRaw).match(
          /half\s*[:=-]?\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)\s*[/,|&]+\s*full\s*[:=-]?\s*(?:₹|rs\.?)?\s*(\d+(?:\.\d+)?)/i
        );
        const halfPrice = halfFullMatch ? parsePriceNumber(halfFullMatch[1]) : undefined;
        const fullPrice = halfFullMatch ? parsePriceNumber(halfFullMatch[2]) : undefined;
        const effectivePrice = fullPrice || price || halfPrice || 0;

        if (name && effectivePrice > 0) {
          const tags = extractInlineTags(name);
          rows.push({
            tempId: createTempId('row', rows.length),
            categoryName: cat,
            name: tags.cleaned,
            price: effectivePrice,
            ...(halfPrice && halfPrice > 0 ? { halfPrice } : {}),
            ...(fullPrice && fullPrice > 0 ? { fullPrice } : {}),
            dietaryType: inferDietaryType(tags.dietaryHint || dietaryCol, tags.cleaned),
            description: descCol || tags.description,
            preparationTime: tags.preparationTime,
            isPopular: tags.isPopular,
            spicyLevel: tags.spicyLevel,
            discountPercentage: 0,
          });
          continue;
        }
      }
    }

    // 2. Category heading check
    const nextNonEmpty = lines.slice(i + 1).find(l => l.trim().length > 0);
    if (looksLikeCategoryHeader(rawLine, nextNonEmpty)) {
      const cleanedHeader = cleanCategoryHeader(rawLine);
      if (cleanedHeader) {
        currentCategory = cleanedHeader;
        continue;
      }
    }

    // 3. Free-form dish line (strip leading numbering/bullets)
    const unbulleted = rawLine
      .replace(/^\d+[.)]\s+/, '')
      .replace(/^[•‣▪▸*-]\s+/, '')
      .trim();

    const tags = extractInlineTags(unbulleted);
    const lineForPrice = tags.cleaned;

    // 3a. Half / Full pricing pattern: e.g. "Butter Chicken - Half 260 / Full 420" or "Dal - H 140 F 240" or "Paneer - 180/320"
    const namedHalfFull = lineForPrice.match(
      /^(.*?)(?:[-–—:.\s]+)\(?\s*(?:half|h)\s*[:=-]?\s*(?:₹|rs\.?|\$)?\s*(\d+(?:\.\d+)?)\s*(?:\/-|rs)?\s*[/,|&]+\s*(?:full|f)\s*[:=-]?\s*(?:₹|rs\.?|\$)?\s*(\d+(?:\.\d+)?)\s*(?:\/-|rs)?\s*\)?$/i
    );
    if (namedHalfFull && namedHalfFull[1].trim()) {
      const name = namedHalfFull[1].replace(/[-–—:]+$/, '').trim();
      const halfPrice = parsePriceNumber(namedHalfFull[2]);
      const fullPrice = parsePriceNumber(namedHalfFull[3]);
      if (name && (halfPrice > 0 || fullPrice > 0)) {
        rows.push({
          tempId: createTempId('row', rows.length),
          categoryName: currentCategory,
          name,
          price: fullPrice || halfPrice,
          ...(halfPrice > 0 ? { halfPrice } : {}),
          ...(fullPrice > 0 ? { fullPrice } : {}),
          dietaryType: inferDietaryType(tags.dietaryHint, name),
          description: tags.description,
          preparationTime: tags.preparationTime,
          isPopular: tags.isPopular,
          spicyLevel: tags.spicyLevel,
          discountPercentage: 0,
        });
        continue;
      }
    }

    const slashHalfFull = lineForPrice.match(
      /^(.*?)(?:[-–—:]|\s{2,}|\s+)(?:₹|rs\.?|\$)?\s*(\d+(?:\.\d+)?)\s*\/\s*(?:₹|rs\.?|\$)?\s*(\d+(?:\.\d+)?)\s*(?:\/-|rs)?$/i
    );
    if (slashHalfFull && slashHalfFull[1].trim()) {
      const name = slashHalfFull[1].replace(/[-–—:]+$/, '').trim();
      const first = parsePriceNumber(slashHalfFull[2]);
      const second = parsePriceNumber(slashHalfFull[3]);
      if (name && first > 0 && second > 0) {
        rows.push({
          tempId: createTempId('row', rows.length),
          categoryName: currentCategory,
          name,
          price: Math.max(first, second),
          halfPrice: Math.min(first, second),
          fullPrice: Math.max(first, second),
          dietaryType: inferDietaryType(tags.dietaryHint, name),
          description: tags.description,
          preparationTime: tags.preparationTime,
          isPopular: tags.isPopular,
          spicyLevel: tags.spicyLevel,
          discountPercentage: 0,
        });
        continue;
      }
    }

    // 3b. Standard single-price line: "Paneer Tikka - ₹240" / "Paneer Tikka 240/-" / "Butter Naan : 55"
    const singlePriceMatch = lineForPrice.match(
      /^(.*?)(?:\s*[-–—:]\s*|\s+)(?:₹|rs\.?|inr|\$)?\s*(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\/-|rs\.?)?$/i
    );
    if (singlePriceMatch && singlePriceMatch[1].trim()) {
      const name = singlePriceMatch[1].replace(/[-–—:]+$/, '').trim();
      const price = parsePriceNumber(singlePriceMatch[2]);
      if (name && price > 0) {
        rows.push({
          tempId: createTempId('row', rows.length),
          categoryName: currentCategory,
          name,
          price,
          dietaryType: inferDietaryType(tags.dietaryHint, name),
          description: tags.description,
          preparationTime: tags.preparationTime,
          isPopular: tags.isPopular,
          spicyLevel: tags.spicyLevel,
          discountPercentage: 0,
        });
      }
    }
  }

  return rows;
}

function splitCsvLine(line: string, delimiter: ',' | '\t'): string[] {
  if (delimiter === '\t') {
    return line.split('\t').map(cell => cell.trim());
  }
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

/**
 * Parses uploaded CSV / Excel TSV data into normalized ParsedMenuRow records.
 */
export function parseDelimitedMenu(
  rawContent: string,
  fallbackCategory = 'Chef Specials'
): ParsedMenuRow[] {
  const lines = rawContent.split(/\r?\n/).filter(l => l.trim().length > 0);
  if (lines.length === 0) return [];

  const delimiter: ',' | '\t' = lines[0].includes('\t') ? '\t' : ',';
  const matrix = lines.map(l => splitCsvLine(l, delimiter));

  const firstRowLower = matrix[0].map(h => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const hasHeader =
    firstRowLower.some(h => ['name', 'dish', 'item', 'itemname', 'dishname'].includes(h)) &&
    firstRowLower.some(h => ['price', 'rate', 'cost', 'fullprice', 'amount'].includes(h));

  const colIndex = (candidates: string[], defaultIdx = -1): number => {
    if (!hasHeader) return defaultIdx;
    return firstRowLower.findIndex(h => candidates.includes(h));
  };

  const idxCat = colIndex(['category', 'section', 'group', 'categoryname'], 0);
  const idxName = colIndex(['name', 'dish', 'item', 'itemname', 'dishname', 'foodname'], hasHeader ? -1 : 1);
  const idxPrice = colIndex(['price', 'rate', 'cost', 'amount', 'baseprice'], hasHeader ? -1 : 2);
  const idxDietary = colIndex(['dietarytype', 'dietary', 'diet', 'veg', 'type'], hasHeader ? -1 : 3);
  const idxHalf = colIndex(['halfprice', 'half'], hasHeader ? -1 : 4);
  const idxFull = colIndex(['fullprice', 'full'], hasHeader ? -1 : 5);
  const idxPrep = colIndex(['preptime', 'preparationtime', 'prep', 'minutes'], hasHeader ? -1 : 6);
  const idxPopular = colIndex(['popular', 'ispopular', 'bestseller'], hasHeader ? -1 : 7);
  const idxDesc = colIndex(['description', 'desc', 'details', 'notes'], hasHeader ? -1 : 8);
  const idxImage = colIndex(['image', 'imageurl', 'photo'], hasHeader ? -1 : 9);

  const startRow = hasHeader ? 1 : 0;
  const rows: ParsedMenuRow[] = [];

  for (let i = startRow; i < matrix.length; i++) {
    const cells = matrix[i];
    if (!cells || cells.every(c => !c)) continue;

    // Support 2-column headerless paste (Dish, Price)
    if (!hasHeader && cells.length === 2) {
      const name = cells[0]?.trim() || '';
      const price = parsePriceNumber(cells[1]);
      if (name && price > 0) {
        rows.push({
          tempId: createTempId('csv', rows.length),
          categoryName: fallbackCategory,
          name,
          price,
          dietaryType: inferDietaryType('', name),
          description: '',
          preparationTime: 15,
          isPopular: false,
          spicyLevel: 0,
          discountPercentage: 0,
        });
      }
      continue;
    }

    const name = (idxName >= 0 ? cells[idxName] : cells[1])?.trim() || '';
    if (!name) continue;

    const categoryName = (idxCat >= 0 ? cells[idxCat] : '')?.trim() || fallbackCategory;
    const rawPrice = parsePriceNumber(idxPrice >= 0 ? cells[idxPrice] : undefined);
    const halfPrice = idxHalf >= 0 ? parsePriceNumber(cells[idxHalf]) : 0;
    const fullPrice = idxFull >= 0 ? parsePriceNumber(cells[idxFull]) : 0;
    const effectivePrice = fullPrice || rawPrice || halfPrice;
    if (effectivePrice <= 0) continue;

    const dietaryRaw = idxDietary >= 0 ? cells[idxDietary] || '' : '';
    const prepRaw = idxPrep >= 0 ? Number(cells[idxPrep]) : 15;
    const popRaw = (idxPopular >= 0 ? cells[idxPopular] : '')?.toLowerCase() || '';
    const desc = (idxDesc >= 0 ? cells[idxDesc] : '')?.trim() || '';
    const image = (idxImage >= 0 ? cells[idxImage] : '')?.trim() || '';

    rows.push({
      tempId: createTempId('csv', rows.length),
      categoryName,
      name,
      price: effectivePrice,
      ...(halfPrice > 0 ? { halfPrice } : {}),
      ...(fullPrice > 0 ? { fullPrice } : {}),
      dietaryType: inferDietaryType(dietaryRaw, name),
      description: desc,
      preparationTime: Number.isFinite(prepRaw) && prepRaw > 0 ? prepRaw : 15,
      isPopular: ['yes', 'true', '1', 'popular'].includes(popRaw),
      spicyLevel: 0,
      discountPercentage: 0,
      ...(image ? { image } : {}),
    });
  }

  return rows;
}

export interface BuiltMenuImportPayload {
  categoriesToSave: MenuCategory[];
  itemsToSave: FoodItem[];
  newCategoryCount: number;
  createdItemCount: number;
  updatedItemCount: number;
  skippedDuplicateCount: number;
}

/**
 * Converts edited ParsedMenuRow records into deduplicated MenuCategory & FoodItem arrays
 * ready for foreign-key-safe batch persistence.
 */
export function buildMenuImportPayload(
  rows: ParsedMenuRow[],
  existingCategories: MenuCategory[],
  existingItems: FoodItem[],
  duplicateMode: 'skip' | 'update' = 'skip'
): BuiltMenuImportPayload {
  const nowIso = new Date().toISOString();
  const baseStamp = Date.now();

  const categoryMap = new Map<string, MenuCategory>();
  for (const cat of existingCategories) {
    categoryMap.set(cat.name.trim().toLowerCase(), cat);
  }

  const newCategories: MenuCategory[] = [];
  let maxOrder = existingCategories.reduce((max, c) => Math.max(max, Number(c.order) || 0), 0);

  const ensureCategory = (rawName: string): MenuCategory => {
    const cleanName = rawName.trim() || 'Chef Specials';
    const key = cleanName.toLowerCase();
    const existing = categoryMap.get(key);
    if (existing) return existing;

    maxOrder += 1;
    const created: MenuCategory = {
      id: `cat-${baseStamp}-${newCategories.length}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      order: maxOrder,
      createdAt: nowIso,
    };
    categoryMap.set(key, created);
    newCategories.push(created);
    return created;
  };

  // Index existing items by lowercase (categoryId + name) and lowercase name fallback
  const existingByCatAndName = new Map<string, FoodItem>();
  for (const item of existingItems) {
    existingByCatAndName.set(`${item.categoryId}::${item.name.trim().toLowerCase()}`, item);
  }

  const itemsToSave: FoodItem[] = [];
  const seenInBatch = new Set<string>();
  let createdItemCount = 0;
  let updatedItemCount = 0;
  let skippedDuplicateCount = 0;

  rows.forEach((row, idx) => {
    const cleanName = row.name.trim();
    if (!cleanName || row.price <= 0) return;

    const category = ensureCategory(row.categoryName);
    const dedupeKey = `${category.id}::${cleanName.toLowerCase()}`;

    // Skip duplicates within the same import batch
    if (seenInBatch.has(dedupeKey)) {
      skippedDuplicateCount += 1;
      return;
    }
    seenInBatch.add(dedupeKey);

    const existing = existingByCatAndName.get(dedupeKey);
    if (existing && duplicateMode === 'skip') {
      skippedDuplicateCount += 1;
      return;
    }

    const portionsList: FoodPortion[] = [];
    if (row.halfPrice && row.halfPrice > 0) {
      portionsList.push({ id: 'half', name: 'Half', price: Number(row.halfPrice) });
    }
    if (row.fullPrice && row.fullPrice > 0) {
      portionsList.push({ id: 'full', name: 'Full', price: Number(row.fullPrice) });
    }
    const hasPortions = portionsList.length > 0;
    const effectivePrice = hasPortions
      ? Number(row.fullPrice || row.halfPrice || row.price)
      : Number(row.price);

    const isVegCalculated = row.dietaryType !== 'non_veg' && row.dietaryType !== 'egg';
    const serializedDesc = serializeFoodItemDescription(
      row.description || '',
      {
        dietaryType: row.dietaryType,
        portions: portionsList,
      },
      undefined,
      portionsList
    );

    const itemPayload: FoodItem = {
      id: existing
        ? existing.id
        : `item-${baseStamp}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      name: cleanName,
      price: effectivePrice,
      image: row.image || existing?.image || DEFAULT_PLACEHOLDER_IMAGE,
      description: serializedDesc,
      categoryId: category.id,
      isVeg: isVegCalculated,
      dietaryType: row.dietaryType,
      preparationTime: row.preparationTime || 15,
      isAvailable: existing ? existing.isAvailable : true,
      isPopular: row.isPopular,
      isRecommended: existing ? existing.isRecommended : false,
      spicyLevel: row.spicyLevel,
      discountPercentage: row.discountPercentage || 0,
      hasPortions,
      portions: portionsList,
      halfPrice: row.halfPrice && row.halfPrice > 0 ? Number(row.halfPrice) : undefined,
      fullPrice: row.fullPrice && row.fullPrice > 0 ? Number(row.fullPrice) : undefined,
      updatedAt: nowIso,
    };

    itemsToSave.push(itemPayload);
    if (existing) {
      updatedItemCount += 1;
    } else {
      createdItemCount += 1;
    }
  });

  // Only persist categories referenced by at least one saved item (or all newly created if items exist)
  const referencedCatIds = new Set(itemsToSave.map(i => i.categoryId));
  const categoriesToSave = newCategories.filter(c => referencedCatIds.has(c.id));

  return {
    categoriesToSave,
    itemsToSave,
    newCategoryCount: categoriesToSave.length,
    createdItemCount,
    updatedItemCount,
    skippedDuplicateCount,
  };
}
