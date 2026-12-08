/** Words of the shared building blocks (FilterBar, BulkBar, MoreMenu, page header, tabs). */
export const uiEn = {
  filters: 'Filters',
  /** The filters button with how many are on. */
  filtersOn: 'Filters · {{count}}',
  activeFilters: 'Filters on',
  removeFilter: 'Remove filter: {{label}} {{value}}',
  clearFilters: 'Clear filters',
  more: 'More',
  showMore: 'Show {{count}} more ({{left}} left)',
  moreSections: 'More sections',
  clearSelection: 'Clear the selection',
  breadcrumb: 'Breadcrumb',
  /** DataTable: the actions column, tick boxes and the row of hidden columns. */
  table: {
    actions: 'Actions',
    actionsFor: 'Actions for {{name}}',
    select: 'Select {{name}}',
    selectAll: 'Select all shown',
    moreData: 'More data',
    moreDataFor: 'More data for {{name}}',
  },
  /** The filters sheet on a phone or tablet: its × and its footer. */
  closeFilters: 'Close the filters',
  clearFiltersShort: 'Clear',
  done: 'Done',
  /** The BulkBar on a phone or tablet: the button that shows the actions. */
  bulkActions: 'Actions',
  moreBulkActions: 'More actions',
  /** The phone's way back in the breadcrumb ("‹"). */
  backTo: 'Back to {{place}}',
  /** The phone's «⋯» with the page's actions, in the top bar. */
  pageActions: 'Actions of the page',
  /** The in-app confirmation (`useConfirm`) that replaces the browser's. */
  confirm: { title: 'Please confirm', ok: 'Confirm', cancel: 'Cancel' },
};

export const uiEs: typeof uiEn = {
  filters: 'Filtros',
  filtersOn: 'Filtros · {{count}}',
  activeFilters: 'Filtros aplicados',
  removeFilter: 'Quitar filtro: {{label}} {{value}}',
  clearFilters: 'Quitar los filtros',
  more: 'Más',
  showMore: 'Mostrar {{count}} más (quedan {{left}})',
  moreSections: 'Más secciones',
  clearSelection: 'Quitar la selección',
  breadcrumb: 'Ruta de navegación',
  table: {
    actions: 'Acciones',
    actionsFor: 'Acciones de {{name}}',
    select: 'Seleccionar {{name}}',
    selectAll: 'Seleccionar todos los mostrados',
    moreData: 'Más datos',
    moreDataFor: 'Más datos de {{name}}',
  },
  closeFilters: 'Cerrar los filtros',
  clearFiltersShort: 'Limpiar',
  done: 'Hecho',
  bulkActions: 'Acciones',
  moreBulkActions: 'Más acciones',
  backTo: 'Volver a {{place}}',
  pageActions: 'Acciones de la página',
  confirm: { title: 'Confirme', ok: 'Confirmar', cancel: 'Cancelar' },
};
