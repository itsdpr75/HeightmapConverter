/* Heightmap Converter · arranque */
async function init() {
  bindUI(); updateOutputRows(); renderHistory(); syncUI();
  init3D();
  await hmSetupWorker();
  loadDemo();
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();