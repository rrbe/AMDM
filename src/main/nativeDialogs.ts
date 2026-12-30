import { app } from '#desktop'
import { resolveLanguage, type Locale } from '../shared/language'
import { settingsStore } from './store/settingsStore'

export function nativeLocale(): Locale {
  return resolveLanguage(settingsStore.get().language, [app.getLocale()])
}

export function nativeDialogs() {
  return messages[nativeLocale()]
}

const messages = {
  en: {
    directory: 'Choose export directory',
    importConnections: 'Import connections',
    exportConnections: 'Export connections',
    connectionFiles: 'Connection files',
    connectionFile: 'Connection file',
    dataFiles: 'Supported data files',
    overwrite: (fileName: string) => ({
      title: 'Confirm file overwrite',
      message: `“${fileName}” already exists`,
      detail: 'Continuing will permanently overwrite the existing file and cannot be undone.',
      buttons: ['Overwrite file', 'Cancel']
    }),
    quit: {
      message: 'Close AMDM?',
      detail:
        'All database connections will be disconnected and running queries will be cancelled. Open tabs and unsaved content will not be restored.',
      buttons: ['Cancel', 'Close AMDM']
    }
  },
  'zh-CN': {
    directory: '选择导出目录',
    importConnections: '导入连接',
    exportConnections: '导出连接',
    connectionFiles: '连接文件',
    connectionFile: '连接文件',
    dataFiles: '支持的数据文件',
    overwrite: (fileName: string) => ({
      title: '确认覆盖文件',
      message: `“${fileName}”已存在`,
      detail: '继续导出将永久覆盖原文件，且无法恢复。确定要覆盖吗？',
      buttons: ['覆盖文件', '取消']
    }),
    quit: {
      message: '关闭 AMDM？',
      detail: '将断开所有数据库连接并取消正在执行的查询。已打开的标签页和未保存的内容不会恢复。',
      buttons: ['取消', '关闭 AMDM']
    }
  },
  'zh-TW': {
    directory: '選擇匯出目錄',
    importConnections: '匯入連線',
    exportConnections: '匯出連線',
    connectionFiles: '連線檔案',
    connectionFile: '連線檔案',
    dataFiles: '支援的資料檔案',
    overwrite: (fileName: string) => ({
      title: '確認覆蓋檔案',
      message: `「${fileName}」已存在`,
      detail: '繼續匯出將永久覆蓋原檔案，且無法復原。確定要覆蓋嗎？',
      buttons: ['覆蓋檔案', '取消']
    }),
    quit: {
      message: '關閉 AMDM？',
      detail: '將中斷所有資料庫連線並取消正在執行的查詢。已開啟的分頁和未儲存的內容不會還原。',
      buttons: ['取消', '關閉 AMDM']
    }
  }
}
