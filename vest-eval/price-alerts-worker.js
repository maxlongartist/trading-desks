const storageKey = 'vedPriceAlerts';
const format = new Intl.NumberFormat('en-US', { maximumFractionDigits: 12 });
let queue = Promise.resolve();
const samples = new Map();

export function handlePriceAlert(message, sender) {
  const market = /^https:\/\/next\.vestmarkets\.com\/trade\/([A-Z0-9][A-Z0-9-]{0,49})(?:[/?#]|$)/i
    .exec(sender.url ?? '')?.[1]?.toUpperCase();
  if (!market || sender.frameId !== 0) return null;
  const result = queue.then(() => updateAlerts(message, market));
  queue = result.catch(() => {});
  return result;
}

async function updateAlerts(message, market) {
  const alerts = (await chrome.storage.local.get(storageKey))[storageKey] ?? [];
  const fired = [];
  switch (message.type) {
    case 'ved-price-add': {
      const { target, direction } = message;
      if (!Number.isFinite(target) || target <= 0 || !['above', 'below'].includes(direction)) {
        return { error: 'Enter a positive target price.' };
      }
      if (alerts.length >= 100) return { error: 'Remove an alert before adding another.' };
      if (alerts.some(alert => !alert.firedAt && alert.market === market &&
        alert.target === target && alert.direction === direction)) return { error: 'That alert is already armed.' };
      alerts.push({ id: crypto.randomUUID(), market, target, direction });
      await chrome.storage.local.set({ [storageKey]: alerts });
      break;
    }
    case 'ved-price-remove': {
      const index = alerts.findIndex(alert => alert.id === message.id);
      if (index !== -1) {
        alerts.splice(index, 1);
        await chrome.storage.local.set({ [storageKey]: alerts });
      }
      break;
    }
    case 'ved-price-sample': {
      const { price } = message;
      if (!Number.isFinite(price) || price <= 0 || message.market !== market) return { alerts, fired };
      samples.set(market, Date.now());
      for (const alert of alerts) {
        if (alert.market !== market || alert.firedAt) continue;
        const reached = alert.direction === 'above' ? price >= alert.target : price <= alert.target;
        if (!reached) continue;
        alert.firedAt = Date.now();
        alert.firedPrice = price;
        alert.message = 'Vest Mid Price ' + format.format(price) + ' reached your ' +
          format.format(alert.target) + ' alert (' + alert.direction + ').';
        fired.push(alert);
      }
      if (fired.length) {
        await chrome.storage.local.set({ [storageKey]: alerts });
        await Promise.allSettled(fired.map(alert => chrome.notifications.create(alert.id, {
          type: 'basic',
          iconUrl: 'price-alert.png',
          title: alert.market + ' price alert',
          message: alert.message
        })));
      }
      break;
    }
  }
  const monitored = [...samples].filter(([, at]) => Date.now() - at < 20000).map(([symbol]) => symbol);
  return { alerts, fired, monitored };
}
