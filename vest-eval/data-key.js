for (const form of document.querySelectorAll('form[data-key-type]')) {
  const type = form.dataset.keyType;
  const input = form.querySelector('input');
  const status = form.querySelector('[role="status"]');
  const buttons = [...form.querySelectorAll('button')];
  const emptyMessage = type === 'ved-key' ? 'No key saved.' : 'No calendar key saved.';

  async function update(value) {
    input.value = '';
    for (const button of buttons) button.disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({ type, value });
      status.textContent = reply.error ?? (reply.saved ? 'Key saved in this browser.' : 'Key cleared.');
    } catch {
      status.textContent = 'Close and reopen Vest Eval Desk.';
    } finally {
      for (const button of buttons) button.disabled = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (event.isTrusted && input.value.trim()) void update(input.value);
  });
  form.querySelector('button[type="button"]').addEventListener('click', event => {
    if (event.isTrusted) void update('');
  });
  chrome.runtime.sendMessage({ type: type + '-status' }).then(reply => {
    status.textContent = reply.saved ? 'A key is saved in this browser.' : emptyMessage;
  }, () => {
    status.textContent = 'Close and reopen Vest Eval Desk.';
  });
}
