import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  X,
  Upload,
  FileSpreadsheet,
  Sparkles,
  ClipboardCopy,
  Check,
  Plus,
  Trash2,
  Download,
  AlertCircle,
  Loader2,
  Star,
  Zap,
  FileText,
} from 'lucide-react';
import { DietaryType, FoodItem, MenuCategory } from '../../types';
import dbService from '../../services/database';
import { FSSAIIndicator } from '../FSSAIIndicator';
import {
  ParsedMenuRow,
  parseSmartMenuText,
  parseDelimitedMenu,
  buildMenuImportPayload,
  SAMPLE_SMART_MENU_TEXT,
  SAMPLE_MENU_CSV,
  AI_MENU_EXTRACTOR_PROMPT,
} from '../../utils/menuImportParser';

interface BulkMenuImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  restaurantId: string;
  restaurantName?: string;
  currency?: string;
  /** Optional preloaded state (provided by MenuManager; fetched automatically if omitted, e.g. from SuperAdmin) */
  existingCategories?: MenuCategory[];
  existingItems?: FoodItem[];
  onImportComplete?: (result: {
    newCategories: MenuCategory[];
    itemsToSave: FoodItem[];
    createdItemCount: number;
    updatedItemCount: number;
    newCategoryCount: number;
    skippedDuplicateCount: number;
  }) => Promise<void> | void;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
}

type ImportMode = 'smart_text' | 'csv_file' | 'quick_grid';

const NEXT_DIETARY: Record<DietaryType, DietaryType> = {
  veg: 'non_veg',
  non_veg: 'egg',
  egg: 'veg',
};

const DIETARY_LABELS: Record<DietaryType, { label: string; badgeClass: string }> = {
  veg: {
    label: 'Veg',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800/50',
  },
  non_veg: {
    label: 'Non-Veg',
    badgeClass: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/30 dark:text-rose-300 dark:border-rose-800/50',
  },
  egg: {
    label: 'Egg',
    badgeClass: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800/50',
  },
};

export const BulkMenuImportModal: React.FC<BulkMenuImportModalProps> = ({
  isOpen,
  onClose,
  restaurantId,
  restaurantName,
  currency = '₹',
  existingCategories: propCategories,
  existingItems: propItems,
  onImportComplete,
  showToast,
}) => {
  const [activeMode, setActiveMode] = useState<ImportMode>('smart_text');
  const [rawText, setRawText] = useState('');
  const [fallbackCategory, setFallbackCategory] = useState('Chef Specials');
  const [duplicateMode, setDuplicateMode] = useState<'skip' | 'update'>('skip');
  const [rows, setRows] = useState<ParsedMenuRow[]>([]);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const [fetchedCategories, setFetchedCategories] = useState<MenuCategory[]>([]);
  const [fetchedItems, setFetchedItems] = useState<FoodItem[]>([]);
  const [isLoadingExisting, setIsLoadingExisting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const existingCategories = propCategories ?? fetchedCategories;
  const existingItems = propItems ?? fetchedItems;

  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);

    if (propCategories && propItems) return;

    let cancelled = false;
    setIsLoadingExisting(true);
    Promise.all([
      dbService.getCategories(restaurantId),
      dbService.getFoodItems(restaurantId),
    ])
      .then(([cats, items]) => {
        if (cancelled) return;
        setFetchedCategories(cats);
        setFetchedItems(items);
      })
      .catch((err) => {
        if (cancelled) return;
        console.warn('Could not load existing tenant menu before import:', err);
      })
      .finally(() => {
        if (!cancelled) setIsLoadingExisting(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isOpen, restaurantId, propCategories, propItems]);

  const categorySuggestions = useMemo(() => {
    const names = new Set<string>();
    existingCategories.forEach((c) => names.add(c.name));
    rows.forEach((r) => {
      if (r.categoryName.trim()) names.add(r.categoryName.trim());
    });
    return Array.from(names);
  }, [existingCategories, rows]);

  const importPreview = useMemo(() => {
    return buildMenuImportPayload(rows, existingCategories, existingItems, duplicateMode);
  }, [rows, existingCategories, existingItems, duplicateMode]);

  if (!isOpen) return null;

  const handleCopyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(AI_MENU_EXTRACTOR_PROMPT);
      setCopiedPrompt(true);
      showToast?.('AI Menu Extractor prompt copied! Paste menu photo + prompt in ChatGPT/Gemini.', 'success');
      setTimeout(() => setCopiedPrompt(false), 2500);
    } catch {
      showToast?.('Copy failed — please copy manually.', 'error');
    }
  };

  const handleParseText = (textOverride?: string) => {
    const source = textOverride ?? rawText;
    if (!source.trim()) {
      setErrorMsg('Please paste menu text or load the sample first.');
      return;
    }
    setErrorMsg(null);
    // Automatically detect CSV/TSV vs free-form smart text
    const firstNonEmpty = source.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
    const looksLikeDelimited =
      firstNonEmpty.includes('\t') ||
      (firstNonEmpty.split(',').length >= 3 && !firstNonEmpty.includes('|'));

    const parsed = looksLikeDelimited
      ? parseDelimitedMenu(source, fallbackCategory)
      : parseSmartMenuText(source, fallbackCategory);

    if (parsed.length === 0) {
      setErrorMsg(
        'No priced items detected. Try format "Dish Name - 240" or "Category | Dish Name | 240 | veg".'
      );
      return;
    }
    setRows(parsed);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);

    const reader = new FileReader();
    reader.onload = (ev) => {
      const content = String(ev.target?.result || '');
      const parsed = parseDelimitedMenu(content, fallbackCategory);
      if (parsed.length === 0) {
        // Fallback to smart text parser for .txt files
        const smartParsed = parseSmartMenuText(content, fallbackCategory);
        if (smartParsed.length === 0) {
          setErrorMsg('No valid dishes found in uploaded file. Download the CSV template to inspect expected columns.');
          return;
        }
        setRows(smartParsed);
        return;
      }
      setRows(parsed);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleDownloadCsvTemplate = () => {
    const blob = new Blob([SAMPLE_MENU_CSV], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'restaurants-os-menu-template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleAddBlankRows = (count: number) => {
    setErrorMsg(null);
    const baseCategory =
      rows[rows.length - 1]?.categoryName ||
      existingCategories[0]?.name ||
      fallbackCategory ||
      'Chef Specials';

    const blanks: ParsedMenuRow[] = Array.from({ length: count }, (_, idx) => ({
      tempId: `grid-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
      categoryName: baseCategory,
      name: '',
      price: 0,
      dietaryType: 'veg',
      description: '',
      preparationTime: 15,
      isPopular: false,
      spicyLevel: 0,
      discountPercentage: 0,
    }));

    setRows((prev) => [...prev, ...blanks]);
  };

  const updateRow = (tempId: string, patch: Partial<ParsedMenuRow>) => {
    setRows((prev) => prev.map((r) => (r.tempId === tempId ? { ...r, ...patch } : r)));
  };

  const removeRow = (tempId: string) => {
    setRows((prev) => prev.filter((r) => r.tempId !== tempId));
  };

  const handleCommitImport = async () => {
    const validRows = rows.filter((r) => r.name.trim() && (r.price > 0 || (r.halfPrice || 0) > 0 || (r.fullPrice || 0) > 0));
    if (validRows.length === 0) {
      setErrorMsg('Add or parse at least one dish with a valid name and price before importing.');
      return;
    }

    const payload = buildMenuImportPayload(validRows, existingCategories, existingItems, duplicateMode);
    if (payload.itemsToSave.length === 0) {
      setErrorMsg('All parsed dishes already exist in this menu (Skipped duplicates). Switch to "Update existing" to overwrite prices.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);

    try {
      if (onImportComplete) {
        await onImportComplete({
          newCategories: payload.categoriesToSave,
          itemsToSave: payload.itemsToSave,
          createdItemCount: payload.createdItemCount,
          updatedItemCount: payload.updatedItemCount,
          newCategoryCount: payload.newCategoryCount,
          skippedDuplicateCount: payload.skippedDuplicateCount,
        });
      } else {
        await dbService.saveCategoriesBulk(restaurantId, payload.categoriesToSave);
        await dbService.saveFoodItemsBulk(restaurantId, payload.itemsToSave);
      }

      const parts: string[] = [];
      if (payload.newCategoryCount > 0) parts.push(`${payload.newCategoryCount} categories`);
      if (payload.createdItemCount > 0) parts.push(`${payload.createdItemCount} new items`);
      if (payload.updatedItemCount > 0) parts.push(`${payload.updatedItemCount} updated items`);
      showToast?.(`Imported ${parts.join(', ')} successfully!`, 'success');
      onClose();
    } catch (err: any) {
      const msg = err?.message || 'Failed to save menu items. Verify admin/manager permissions and retry.';
      setErrorMsg(msg);
      showToast?.(msg, 'error');
    } finally {
      setIsSaving(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSaving) onClose();
      }}
    >
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-3xl sm:rounded-3xl w-full max-w-5xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden animate-scale-in">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0 bg-slate-50/70 dark:bg-slate-950/60">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-emerald-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <Zap className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base sm:text-lg font-black text-slate-900 dark:text-white tracking-tight truncate">
                Quick Bulk Menu Importer
                {restaurantName ? ` — ${restaurantName}` : ''}
              </h2>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Paste WhatsApp/PDF menu text, upload CSV/Excel, or extract from a menu photo via AI in seconds.
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 flex items-center justify-center cursor-pointer transition-colors shrink-0"
            aria-label="Close bulk menu importer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {isLoadingExisting && (
            <div className="flex items-center gap-2 text-xs font-bold text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-800">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-600 dark:text-emerald-400" />
              <span>Loading existing categories & items for duplicate matching...</span>
            </div>
          )}

          {/* Mode Tabs */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex bg-slate-100 dark:bg-slate-800 p-1 rounded-2xl border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setActiveMode('smart_text')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeMode === 'smart_text'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <FileText className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                <span>Smart Text / AI Paste</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveMode('csv_file')}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeMode === 'csv_file'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                <span>CSV / Excel Upload</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setActiveMode('quick_grid');
                  if (rows.length === 0) handleAddBlankRows(5);
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeMode === 'quick_grid'
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Plus className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Rapid Grid Entry</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleCopyPrompt}
              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/30 dark:hover:bg-indigo-950/50 dark:text-indigo-300 dark:border-indigo-800/60 flex items-center gap-1.5 transition-all cursor-pointer"
              title="Got a menu photo or PDF? Copy this prompt, upload the photo to ChatGPT/Gemini, and paste the result below!"
            >
              {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <ClipboardCopy className="w-3.5 h-3.5" />}
              <span>{copiedPrompt ? 'Prompt Copied!' : 'Copy Menu Photo → AI Prompt'}</span>
            </button>
          </div>

          {/* Input Section based on Active Mode */}
          {activeMode === 'smart_text' && (
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                  Paste restaurant menu text (supports <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px]">## Category</code>, <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px]">Dish - 240</code>, <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px]">Half 180 / Full 320</code>, Excel paste, or <code className="px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-[10px]">|</code> columns)
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRawText(SAMPLE_SMART_MENU_TEXT);
                      handleParseText(SAMPLE_SMART_MENU_TEXT);
                    }}
                    className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    Load Example Menu
                  </button>
                  {rawText && (
                    <button
                      type="button"
                      onClick={() => setRawText('')}
                      className="text-[11px] font-bold text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400 cursor-pointer"
                    >
                      Clear Text
                    </button>
                  )}
                </div>
              </div>

              <textarea
                rows={7}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder={`## Starters\nPaneer Tikka - 240 [veg] (Chargrilled cottage cheese)\nChicken Tikka - 290 [non-veg] [popular]\n\n## Main Course\nDal Makhani - Half 160 / Full 280 [veg]\nButter Chicken - Half 280 / Full 460 [non-veg]`}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl p-3 text-xs font-mono text-slate-900 dark:text-slate-100 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 resize-y"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap">
                    Default Category:
                  </label>
                  <input
                    type="text"
                    value={fallbackCategory}
                    onChange={(e) => setFallbackCategory(e.target.value)}
                    list="bulk-category-list"
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500 w-44"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => handleParseText()}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2 rounded-xl flex items-center gap-1.5 shadow-sm cursor-pointer active:scale-95 transition-all"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>Parse Menu Into Preview Table</span>
                </button>
              </div>
            </div>
          )}

          {activeMode === 'csv_file' && (
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 flex flex-col sm:flex-row items-center justify-between gap-4">
              <div className="space-y-1 text-center sm:text-left">
                <h4 className="text-sm font-black text-slate-900 dark:text-white">
                  Upload Restaurant CSV / Excel TSV File
                </h4>
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Columns supported: <span className="font-mono text-[11px]">Category, Name, Price, DietaryType, HalfPrice, FullPrice, PrepTime, Popular, Description</span>
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadCsvTemplate}
                  className="px-3.5 py-2 rounded-xl text-xs font-bold border border-slate-300 dark:border-slate-700 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download CSV Template</span>
                </button>

                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".csv,.tsv,.txt"
                  className="hidden"
                  onChange={handleFileUpload}
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white flex items-center gap-1.5 shadow-sm cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Choose CSV / TXT File</span>
                </button>
              </div>
            </div>
          )}

          {activeMode === 'quick_grid' && (
            <div className="bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                Rapid Grid Entry: Type Category, Dish Name, Price & Half/Full prices inline and save everything in one batch.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleAddBlankRows(1)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+1 Row</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleAddBlankRows(5)}
                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+5 Rows</span>
                </button>
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/60 text-rose-700 dark:text-rose-300 px-4 py-3 rounded-2xl text-xs font-bold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Editable Review Table */}
          {rows.length > 0 && (
            <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden bg-white dark:bg-slate-900">
              <div className="px-4 py-2.5 bg-slate-50 dark:bg-slate-950/60 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                  <span className="text-slate-800 dark:text-slate-100 font-black">
                    Review & Edit ({rows.length} rows)
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-300 dark:border-emerald-800/40">
                    +{importPreview.newCategoryCount} New Categories
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/30 dark:text-indigo-300 dark:border-indigo-800/40">
                    {importPreview.createdItemCount + importPreview.updatedItemCount} Items Ready
                  </span>
                  {importPreview.skippedDuplicateCount > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 dark:bg-amber-950/30 dark:text-amber-300 dark:border-amber-800/40">
                      {importPreview.skippedDuplicateCount} Duplicate(s) Skipped
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => handleAddBlankRows(1)}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Row</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRows([])}
                    className="px-2.5 py-1 rounded-lg text-[11px] font-bold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30 cursor-pointer"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-[38vh]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 text-[10px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-700">
                    <tr>
                      <th className="px-2.5 py-2 w-36">Category</th>
                      <th className="px-2.5 py-2 min-w-[170px]">Dish Name *</th>
                      <th className="px-2.5 py-2 w-24">Price ({currency})</th>
                      <th className="px-2.5 py-2 w-20">Half ({currency})</th>
                      <th className="px-2.5 py-2 w-20">Full ({currency})</th>
                      <th className="px-2.5 py-2 w-28">Dietary</th>
                      <th className="px-2.5 py-2 w-16 text-center">Pop</th>
                      <th className="px-2.5 py-2 min-w-[140px]">Description</th>
                      <th className="px-2.5 py-2 w-10"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {rows.map((row) => {
                      const dMeta = DIETARY_LABELS[row.dietaryType];
                      return (
                        <tr key={row.tempId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.categoryName}
                              list="bulk-category-list"
                              placeholder="Category"
                              onChange={(e) => updateRow(row.tempId, { categoryName: e.target.value })}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-semibold text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.name}
                              placeholder="Dish Name"
                              onChange={(e) => updateRow(row.tempId, { name: e.target.value })}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-bold text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={row.price || ''}
                              placeholder="0"
                              onChange={(e) => updateRow(row.tempId, { price: Number(e.target.value) || 0 })}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs font-black text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={row.halfPrice || ''}
                              placeholder="—"
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                updateRow(row.tempId, {
                                  halfPrice: val > 0 ? val : undefined,
                                  price: row.fullPrice || val || row.price,
                                });
                              }}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={row.fullPrice || ''}
                              placeholder="—"
                              onChange={(e) => {
                                const val = Number(e.target.value) || 0;
                                updateRow(row.tempId, {
                                  fullPrice: val > 0 ? val : undefined,
                                  price: val > 0 ? val : row.price,
                                });
                              }}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5">
                            <button
                              type="button"
                              onClick={() => updateRow(row.tempId, { dietaryType: NEXT_DIETARY[row.dietaryType] })}
                              className={`w-full px-2 py-1 rounded-lg border text-[11px] font-bold flex items-center gap-1.5 justify-center cursor-pointer transition-colors ${dMeta.badgeClass}`}
                              title="Click to cycle Veg / Non-Veg / Egg"
                            >
                              <FSSAIIndicator type={row.dietaryType} size={11} />
                              <span>{dMeta.label}</span>
                            </button>
                          </td>
                          <td className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => updateRow(row.tempId, { isPopular: !row.isPopular })}
                              className={`p-1 rounded-lg cursor-pointer transition-colors ${
                                row.isPopular
                                  ? 'text-amber-500 bg-amber-50 dark:bg-amber-950/30'
                                  : 'text-slate-400 hover:text-amber-500 dark:text-slate-500'
                              }`}
                              title="Toggle Popular Badge"
                            >
                              <Star className={`w-4 h-4 ${row.isPopular ? 'fill-current' : ''}`} />
                            </button>
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={row.description}
                              placeholder="Optional description..."
                              onChange={(e) => updateRow(row.tempId, { description: e.target.value })}
                              className="w-full bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-700 dark:text-slate-300 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                            />
                          </td>
                          <td className="p-1.5 text-center">
                            <button
                              type="button"
                              onClick={() => removeRow(row.tempId)}
                              className="p-1 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 cursor-pointer"
                              title="Remove row"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <datalist id="bulk-category-list">
            {categorySuggestions.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>

        {/* Footer */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/90 dark:bg-slate-950/80 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-xs">
            <span className="font-bold text-slate-600 dark:text-slate-400">If dish already exists:</span>
            <select
              value={duplicateMode}
              onChange={(e) => setDuplicateMode(e.target.value as 'skip' | 'update')}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl px-2.5 py-1.5 text-xs font-bold text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:ring-2 focus:ring-emerald-500"
            >
              <option value="skip">Skip existing items</option>
              <option value="update">Update price & details</option>
            </select>
          </div>

          <div className="flex items-center gap-2.5 ml-auto">
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isSaving || importPreview.itemsToSave.length === 0}
              onClick={handleCommitImport}
              className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white text-xs font-black flex items-center gap-2 shadow-sm cursor-pointer transition-all"
            >
              {isSaving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
              <span>
                {isSaving
                  ? 'Importing Menu...'
                  : `Import ${importPreview.itemsToSave.length} Dish${importPreview.itemsToSave.length === 1 ? '' : 'es'}`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};

export default BulkMenuImportModal;
