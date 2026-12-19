/** Статті з API Altegio під назвами, що зберігаються в операціях Kresco. */
export const EXPENSE_CATEGORY_ALIASES: Record<string, string> = {
  "Miscellaneous expenses": "Інші витрати",
  "Consumables purchase": "Закупівля матеріалів",
  "Маркетинг": "Маркетинг CMM",
  "Product purchase": "Закупівля товарів",
  "Закуплено товару": "Закупівля товарів",
  "Закуплений товар": "Закупівля товарів",
  "Team salaries": "Зарплата співробітникам",
  "Rent": "Оренда",
  "Taxes and fees": "Податки та збори",
};

/** Назва статті українською (Altegio частину статей віддає англійською). */
export function expenseCategoryLabel(category: string): string {
  return EXPENSE_CATEGORY_ALIASES[category] || category;
}
