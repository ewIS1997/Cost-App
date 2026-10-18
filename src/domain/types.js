/** Persisted records below describe storage and backup boundaries, not display projections. */
/** @typedef {{ id: string, boqCode: string, resource: string, cqbi: number|null, unit: string, cr: number|null, rate: number|null, override: number|null, boqQty: number|null, remark: string, expressions?: Object<string,string> }} CostRow */
/** Numeric expressions retain source text beside evaluated inputs. Zero is an input, not a missing (null) value. cost, usedCost and totalCost are derived, never persisted. */
/** @typedef {{ search: string, condition: string, conditionValue: string, conditionValue2: string, selected: string[]|null }} ColumnFilter */
/** reportRemarks and reportDescriptions contain independent summary-report text keyed by normalized BQ code; row-level CostRow.remark remains separate. */
/** UnassignedReportItem holds a BQ item and its Cost Load resource rows until the item is assigned to a real worksheet. attachmentSheetId/code retain existing image ownership during that period. */
/** @typedef {{ id:string, boqCode:string, description:string, remark:string, rows:CostRow[], attachmentSheetId:string|null, attachmentCode:string }} UnassignedReportItem */
/** @typedef {{ schemaVersion: 4, rows: CostRow[], reportRemarks?: Object<string,string>, reportDescriptions?: Object<string,string>, columnWidths: number[], filters: Object<string,ColumnFilter>, sort: {col:number,direction:'asc'|'desc'}|null, hiddenColumnKeys: string[] }} WorksheetData */
/** @typedef {{ id:string, projectId:string, name:string, position:number, data:WorksheetData, createdAt:string, updatedAt:string }} SheetRecord */
/** @typedef {{ id:string, name:string, activeSheetId:string, darkMode:boolean, unassignedItems?:UnassignedReportItem[], routeSlug?:string, routeAliases?:string[], createdAt:string, updatedAt:string }} ProjectRecord */
/** @typedef {{ id:string, projectId:string, name:string, sourceSheetName:string, sourceBoqCode:string, rows:Omit<CostRow,'id'|'boqCode'>[], createdAt:string, updatedAt:string }} AssemblyRecord */
/** @typedef {{ id:string, projectId:string, sheetId:string, boqCode:string, originCode?:string, itemRowIds?:string[], position:number, mimeType:string, width:number, height:number, createdAt:string }} AttachmentRecord */
/** @typedef {{ id:string, projectId:string, sheetId:string, blob:Blob }} AttachmentBlobRecord */
/** @typedef {AttachmentRecord & { data:string }} BackupAttachmentRecord Base64 image data replaces the blob in JSON backups. */
/** @typedef {{ id:'app', schemaVersion:3, theme:'system'|'light'|'warm'|'dark'|'neon', fontSize:'small'|'default'|'large', fontFamily:'inter'|'manrope'|'source-sans-3'|'atkinson-hyperlegible', density:'compact'|'comfortable', quantityDecimals:number, costDecimals:number, useGrouping:boolean, currencyLabel:string, defaultDarkMode:boolean, defaultRemarkVisible:boolean, storageNoticeDismissed:boolean }} AppSettings */
/** @typedef {{ type:'doc', content:{ type:'paragraph', content?:{ type:'text', text:string, marks?:Object[] }[] }[] }} RfiRichText */
/** @typedef {{ type:'text', richText:RfiRichText } | { type:'image', imageId:string, displayWidth:number, alignment?:'left'|'center'|'right', annotations:Object[] } | { type:'table', displayWidth:number, rows:RfiRichText[][] }} RfiInquiryBlock */
/** @typedef {{ id:string, position:number, serialOverride:string|null, createdAt:string, updatedAt:string, cells:{ inquiry:{ blocks:RfiInquiryBlock[] }, response:{ blocks:RfiInquiryBlock[] } } }} RfiRow */
/** @typedef {{ projectId:string, schemaVersion:5, revision:number, columnWidths:[number,number,number], headers:{ inquiry:string, response:string }, rows:RfiRow[], updatedAt:string }} RfiDocument */
/** @typedef {{ id:string, projectId:string, blob:Blob, mimeType:string, width:number, height:number, createdAt:string }} RfiImageBlobRecord */
/** @typedef {{ backupType:'boq-cost-load-project', schemaVersion:1, exportedAt:string, project:ProjectRecord, sheets:SheetRecord[], assemblies?:AssemblyRecord[], attachments?:BackupAttachmentRecord[] }} ProjectBackupV1 */
/** @typedef {{ backupType:'boq-cost-load-all-projects', schemaVersion:1, exportedAt:string, projects:ProjectRecord[], sheets:SheetRecord[], assemblies?:AssemblyRecord[], attachments?:BackupAttachmentRecord[], settings:AppSettings }} AllProjectsBackupV1 */
