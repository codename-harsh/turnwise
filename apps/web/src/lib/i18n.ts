import { useCallback, useSyncExternalStore } from 'react';

import type { Lang } from '@turnwise/core';

export type { Lang };

const en = {
  // patient
  leaveAt: 'Leave at', leaveNow: 'Leave now', yourTurn: 'Your turn', goIn: 'Please go in to the doctor.',
  almost: 'You are next', stayClose: 'Stay near the door.', atClinic: 'You are here', sitTight: 'We will call your number.',
  turnBetween: 'Your turn is likely between {a} and {b}.', now: 'Now', you: 'You', ahead: '{n} ahead of you', wait: 'Wait',
  travel: 'How far are you?', minutes: 'min', pin: 'Keep this at the top of your phone', pinHelp: 'It updates by itself, even with this page closed. It rings when it is time to leave.', turnOn: 'Turn on', turnOff: 'Turn off',
  alertMe: 'Alert me when to leave', alertsLive: 'Live at the top of your phone. You can close this page.', alertsOn: 'Alert is on. You can close this page.',
  alertsBlocked: 'Notifications are blocked. Keep this page open, or allow them in browser settings.',
  alertsNone: 'This browser cannot send alerts. Keep this page open.', alertsInstall: 'On iPhone: Share, then Add to Home Screen, then open it from there to get alerts.',
  alertsFailed: 'The alert could not be turned on. Please try again.',
  reached: 'I have reached the clinic', cancel: 'I am not coming', cancelSure: 'Cancel this token?', yesCancel: 'Yes, cancel', keep: 'Keep it',
  missed: 'You missed your turn', missedHelp: 'Tell the reception desk and they will add you back.',
  left: 'Token cancelled', leftHelp: 'Changed your mind? Ask the reception desk to add you back.',
  done: 'All done', doneHelp: 'Take care.', closed: 'The clinic has closed for today', closedHelp: 'Please call the clinic about your visit.',
  doctorBack: 'Doctor expected at {a}', stale: 'The clinic has been offline for {n} min. The real queue may be ahead of this.',
  lost: 'No internet on this phone. Showing the last update.', unknown: 'Waiting for the clinic', unknownHelp: 'This token has not reached us yet. The clinic may be offline. This page updates by itself.',
  worse: 'Feeling worse? Do not wait for the alert. Go now, or call 112.', loading: 'Loading', tryAgain: 'That did not work. Please try again.',
  // connect
  connectTitle: 'Connect to your clinic', connectHelp: 'Type the 5 letters from the poster at the reception desk, or scan its QR with your camera.', code: 'Clinic code', connect: 'Connect',
  noClinic: 'No clinic has this code. Please check the letters.', chooseDoctor: 'Which doctor?', waitingN: '{n} waiting', comeNow: 'New token: about {n} wait',
  yourNumber: 'Your token number', follow: 'Follow my number', noNumber: 'This number has not been given out today.', finished: 'This number is already finished.',
  noToken: 'No token yet? The reception desk gives you one.', backTo: 'Back to token {n}', otherClinic: 'Another clinic',
  // desk
  next: 'Next', callN: 'Call {n}', finish: 'Finish', nobody: 'No one is waiting', withDoctor: 'With the doctor', noOne: 'No one inside',
  newToken: 'New token', urgent: 'Urgent', noShow: 'Did not come', undo: 'Undo', breakLate: 'Doctor away', back: 'Doctor is back', awayUntil: 'Doctor away until {a}',
  waiting: 'Waiting', here: 'Here', bringBack: 'Bring back', missedList: 'Missed or cancelled', callNow: 'Call now', share: 'Show QR',
  synced: 'All saved', offline: 'No internet. Saved on this phone.', toSend: '{n} to send', removed: 'This desk was removed from the clinic.',
  scan: 'Ask the patient to scan this', whatsapp: 'Send on WhatsApp', copy: 'Copy link', copied: 'Copied', closeSheet: 'Done',
  waText: 'Your token at {c} is {n}. Wait at home, this link tells you when to leave: {u}',
  howLong: 'How long will the doctor be away?', closeDay: 'Close for today', reopen: 'Open again', dayClosed: 'Closed for today', emptyQueue: 'Press New token when the first patient comes.',
  desk: 'Desk', setup: 'Setup', doctors: 'Doctors',
};
export type Key = keyof typeof en;

const hi: Record<Key, string> = {
  leaveAt: 'घर से निकलें', leaveNow: 'अभी निकलिए', yourTurn: 'आपकी बारी', goIn: 'कृपया डॉक्टर के पास जाइए।',
  almost: 'अगला नंबर आपका', stayClose: 'दरवाज़े के पास रहिए।', atClinic: 'आप पहुँच गए', sitTight: 'आपका नंबर बुलाया जाएगा।',
  turnBetween: 'आपकी बारी {a} से {b} के बीच आ सकती है।', now: 'अभी', you: 'आप', ahead: 'आपसे आगे {n}', wait: 'इंतज़ार',
  travel: 'आप कितनी दूर हैं?', minutes: 'मिनट', pin: 'इसे फ़ोन में सबसे ऊपर रखें', pinHelp: 'पेज बंद होने पर भी अपने आप अपडेट होगा। निकलने के समय घंटी बजेगी।', turnOn: 'चालू करें', turnOff: 'बंद करें',
  alertMe: 'निकलने का समय बताएँ', alertsLive: 'फ़ोन में सबसे ऊपर लाइव है। यह पेज बंद कर सकते हैं।', alertsOn: 'अलर्ट चालू है। यह पेज बंद कर सकते हैं।',
  alertsBlocked: 'नोटिफ़िकेशन बंद हैं। यह पेज खुला रखें या ब्राउज़र सेटिंग में चालू करें।',
  alertsNone: 'इस ब्राउज़र में अलर्ट नहीं आ सकता। यह पेज खुला रखें।', alertsInstall: 'iPhone पर: Share, फिर Add to Home Screen करें, और वहीं से खोलें।',
  alertsFailed: 'अलर्ट चालू नहीं हुआ। फिर से कोशिश करें।',
  reached: 'मैं क्लिनिक पहुँच गया/गई', cancel: 'मैं नहीं आ रहा/रही', cancelSure: 'टोकन रद्द करें?', yesCancel: 'हाँ, रद्द करें', keep: 'रहने दें',
  missed: 'आपकी बारी निकल गई', missedHelp: 'रिसेप्शन पर बताइए, आपको फिर से जोड़ दिया जाएगा।',
  left: 'टोकन रद्द हो गया', leftHelp: 'आना है? रिसेप्शन से फिर जोड़ने को कहिए।',
  done: 'हो गया', doneHelp: 'अपना ध्यान रखिए।', closed: 'क्लिनिक आज के लिए बंद है', closedHelp: 'अपनी विज़िट के लिए क्लिनिक को फ़ोन करें।',
  doctorBack: 'डॉक्टर {a} तक आ सकते हैं', stale: 'क्लिनिक का इंटरनेट {n} मिनट से बंद है। असली नंबर आगे हो सकता है।',
  lost: 'आपके फ़ोन में इंटरनेट नहीं है। यह पिछली जानकारी है।', unknown: 'क्लिनिक का इंतज़ार', unknownHelp: 'यह टोकन अभी हम तक नहीं पहुँचा। शायद क्लिनिक का इंटरनेट बंद है। पेज अपने आप अपडेट होगा।',
  worse: 'तबीयत बिगड़ रही है? अलर्ट का इंतज़ार न करें। अभी जाइए या 112 पर कॉल करें।', loading: 'लोड हो रहा है', tryAgain: 'नहीं हो पाया। फिर से कोशिश करें।',
  connectTitle: 'अपने क्लिनिक से जुड़ें', connectHelp: 'रिसेप्शन के पोस्टर पर लिखे 5 अक्षर टाइप करें, या कैमरे से उसका QR स्कैन करें।', code: 'क्लिनिक कोड', connect: 'जुड़ें',
  noClinic: 'इस कोड का कोई क्लिनिक नहीं मिला। अक्षर फिर से देखें।', chooseDoctor: 'कौन से डॉक्टर?', waitingN: '{n} इंतज़ार में', comeNow: 'नया टोकन: लगभग {n} इंतज़ार',
  yourNumber: 'आपका टोकन नंबर', follow: 'मेरा नंबर दिखाएँ', noNumber: 'यह नंबर आज नहीं दिया गया है।', finished: 'यह नंबर पूरा हो चुका है।',
  noToken: 'टोकन नहीं है? रिसेप्शन से लीजिए।', backTo: 'टोकन {n} पर वापस', otherClinic: 'दूसरा क्लिनिक',
  next: 'अगला', callN: '{n} को बुलाएँ', finish: 'पूरा हुआ', nobody: 'कोई इंतज़ार में नहीं', withDoctor: 'डॉक्टर के पास', noOne: 'अंदर कोई नहीं',
  newToken: 'नया टोकन', urgent: 'अर्जेंट', noShow: 'नहीं आए', undo: 'वापस लें', breakLate: 'डॉक्टर बाहर', back: 'डॉक्टर आ गए', awayUntil: 'डॉक्टर {a} तक बाहर',
  waiting: 'इंतज़ार में', here: 'पहुँचे', bringBack: 'वापस जोड़ें', missedList: 'छूटे या रद्द', callNow: 'अभी बुलाएँ', share: 'QR दिखाएँ',
  synced: 'सब सेव है', offline: 'इंटरनेट नहीं है। इसी फ़ोन में सेव है।', toSend: '{n} भेजना बाकी', removed: 'यह डेस्क क्लिनिक से हटा दिया गया है।',
  scan: 'मरीज़ से यह स्कैन करवाएँ', whatsapp: 'WhatsApp पर भेजें', copy: 'लिंक कॉपी करें', copied: 'कॉपी हो गया', closeSheet: 'ठीक है',
  waText: '{c} में आपका टोकन {n} है। घर पर रहिए, यह लिंक बताएगा कब निकलना है: {u}',
  howLong: 'डॉक्टर कितनी देर बाहर रहेंगे?', closeDay: 'आज के लिए बंद करें', reopen: 'फिर खोलें', dayClosed: 'आज के लिए बंद', emptyQueue: 'पहला मरीज़ आने पर नया टोकन दबाएँ।',
  desk: 'डेस्क', setup: 'सेटिंग', doctors: 'डॉक्टर',
};

export type Translate = (key: Key, values?: Record<string, string | number>) => string;
export const translator = (lang: Lang): Translate => (key, values = {}) =>
  (lang === 'hi' ? hi : en)[key].replace(/\{(\w)\}/g, (_, name: string) => String(values[name] ?? ''));

const listeners = new Set<() => void>();
let current: Lang = (() => {
  try {
    const saved = localStorage.getItem('turnwise-lang');
    if (saved === 'en' || saved === 'hi') return saved;
  } catch { /* storage can be blocked */ }
  return navigator.language.startsWith('hi') ? 'hi' : 'en';
})();

export function useLang(): { lang: Lang; t: Translate; toggle: () => void } {
  const lang = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => current);
  const t = useCallback<Translate>((key, values) => translator(lang)(key, values), [lang]);
  const toggle = useCallback(() => {
    current = current === 'en' ? 'hi' : 'en';
    try { localStorage.setItem('turnwise-lang', current); } catch { /* still works for this visit */ }
    listeners.forEach((l) => l());
  }, []);
  return { lang, t, toggle };
}
