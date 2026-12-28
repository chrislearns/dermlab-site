'use strict';
const drawer = document.getElementById('drawer');
const detail = document.getElementById('detail');
const closePanel = drawer.querySelector('.close');

for (const button of document.querySelectorAll('[data-panel]')) {
  button.setAttribute('aria-haspopup', 'dialog');
  button.addEventListener('click', () => {
    const panel = document.getElementById(button.dataset.panel);
    detail.replaceChildren(panel.content.cloneNode(true));
    detail.querySelector('h2').id = 'detailTitle';
    drawer.showModal();
    drawer.scrollTop = 0;
    closePanel.focus({ preventScroll: true });
  });
}
closePanel.onclick = () => drawer.close();
drawer.onclick = event => {
  if (event.target === drawer && event.clientX < drawer.getBoundingClientRect().left) drawer.close();
};
const menu = document.getElementById('menu');
const hamburger = document.getElementById('hamburger');
function nav(open) {
  menu.classList.toggle('open', open);
  hamburger.setAttribute('aria-expanded', String(open));
}
hamburger.onclick = () => nav(!menu.classList.contains('open'));
document.addEventListener('click', event => {
  if (!hamburger.contains(event.target)) nav(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.classList.contains('open')) {
    nav(false);
    hamburger.focus();
  }
});
