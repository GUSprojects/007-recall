import { initialData } from './model.mjs';

const bank = 'praktiki-007';
const storeName = 'workspace';
const key = 'data';
let connection;

function open() {
  if (!connection) {
    connection = new Promise((resolve, reject) => {
      const request = indexedDB.open(bank, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(storeName);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Закройте другие окна приложения и попробуйте снова.'));
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
    });
    connection.catch(() => { connection = null; });
  }
  return connection;
}

async function transaction(change) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, change ? 'readwrite' : 'readonly');
    const store = tx.objectStore(storeName);
    const request = store.get(key);
    let state;
    let result;
    let error;
    tx.oncomplete = () => resolve({ state, result });
    tx.onabort = () => reject(error ?? tx.error ?? new Error('Запись прервана.'));
    request.onsuccess = () => {
      try {
        state = request.result ?? initialData();
        if (state.schema !== 1) throw new Error('Эти данные созданы другой версией приложения.');
        if (change) {
          result = change(state);
          store.put(state, key);
        }
      } catch (failure) {
        error = failure;
        tx.abort();
      }
    };
  });
}

export async function readState() {
  return (await transaction()).state;
}

export function writeState(change) {
  return transaction(change);
}
