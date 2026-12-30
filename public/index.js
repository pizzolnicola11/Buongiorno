import { $, api } from './common.js';
import { pizzaSvg } from './pizza.js';

$('#pizza').innerHTML = pizzaSvg(10, { fresh: 10, label: false });

const saved = localStorage.getItem('pl_card');
if (saved) {
  $('#mine').hidden = false;
  $('#mine a').href = '/c/' + encodeURIComponent(saved);
  $('#join').hidden = true;
}

$('#join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target;
  const button = $('button', form);
  button.disabled = true;
  $('.error', form).textContent = '';
  try {
    const { token } = await api('/signup', { method: 'POST', body: Object.fromEntries(new FormData(form)) });
    location.href = '/c/' + token;
  } catch (err) {
    $('.error', form).textContent = err.message;
    button.disabled = false;
  }
});
