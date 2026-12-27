import React, { useEffect, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import BookshelfScreen from './src/screens/BookshelfScreen';
import ReaderScreen from './src/screens/ReaderScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import { loadSettings, saveSettings, DEFAULT_SETTINGS } from './src/core/store';

export default function App() {
  const [route, setRoute] = useState({ name: 'shelf' });
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);

  useEffect(() => { loadSettings().then(setSettings); }, []);

  const changeSettings = s => { setSettings(s); saveSettings(s); };

  return (
    <>
      <StatusBar style="dark" />
      {route.name === 'shelf' && (
        <BookshelfScreen
          onOpen={book => setRoute({ name: 'reader', book })}
          onSettings={() => setRoute({ name: 'settings', from: 'shelf' })} />
      )}
      {route.name === 'reader' && (
        <ReaderScreen book={route.book} settings={settings}
          onBack={() => setRoute({ name: 'shelf' })}
          onSettingsChange={changeSettings} />
      )}
      {route.name === 'settings' && (
        <SettingsScreen settings={settings} onChange={changeSettings}
          onBack={() => setRoute({ name: 'shelf' })} />
      )}
    </>
  );
}
