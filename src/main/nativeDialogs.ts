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
    update: {
      current: 'You are up to date.',
      download: 'Download update',
      skip: 'Skip this version',
      later: 'Later',
      ready: 'Update downloaded.',
      restart: 'Restart and install',
      onQuit: 'Install on quit',
      scheduled: 'The update will be installed when you quit AMDM.',
      readOnly: 'Download the update to a writable location.',
      ok: 'OK'
    },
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
    update: {
      current: '已是最新版本。',
      download: '下载更新',
      skip: '跳过此版本',
      later: '稍后提醒',
      ready: '更新已下载。',
      restart: '安装并重启',
      onQuit: '退出时安装',
      scheduled: '将在退出 AMDM 时安装更新。',
      readOnly: '请将更新下载到有写入权限的位置。',
      ok: '好'
    },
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
    update: {
      current: '已是最新版本。',
      download: '下載更新',
      skip: '略過此版本',
      later: '稍後提醒',
      ready: '更新已下載。',
      restart: '安裝並重新啟動',
      onQuit: '結束時安裝',
      scheduled: '將在結束 AMDM 時安裝更新。',
      readOnly: '請將更新下載至有寫入權限的位置。',
      ok: '好'
    },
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
