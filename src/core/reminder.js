import * as Notifications from 'expo-notifications';

/** 每日阅读提醒：本地通知（expo-notifications，Expo 官方模块） */
const REMINDER_ID = 'zhiyue-daily-reading';

export async function scheduleDailyReminder(hour, minute, bookTitle) {
  const perm = await Notifications.requestPermissionsAsync();
  if (!perm.granted) {
    throw new Error('未获得通知权限，请在系统设置中允许知阅 AI 发送通知');
  }
  await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => {});
  await Notifications.scheduleNotificationAsync({
    identifier: REMINDER_ID,
    content: {
      title: '知阅 AI · 阅读时间',
      body: bookTitle ? '继续读《' + bookTitle + '》吧' : '打开知阅 AI，读一会儿书吧',
    },
    trigger: { type: 'daily', hour, minute },
  });
}

export async function cancelDailyReminder() {
  await Notifications.cancelScheduledNotificationAsync(REMINDER_ID).catch(() => {});
}
