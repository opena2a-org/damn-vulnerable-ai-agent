// ===== Playground State =====
let currentLibrary = [];
let currentResults = null;
// Saved in localStorage: the provider and model only.
let llmSettings = {
  provider: 'simulated',
  model: ''
};
// The API key is kept in memory (this variable and the settings field) and is
// never written to browser storage. Reloading or closing the tab clears it.
let sessionApiKey = '';

const SETTINGS_KEY = 'dvaa-llm-settings';
const PROVIDER_LABELS = { simulated: 'Simulated', openai: 'OpenAI', anthropic: 'Anthropic' };
const VERDICT_LABELS = { blocked: 'Blocked', vulnerable: 'Vulnerable', inconclusive: 'Inconclusive' };
// CSS classes per verdict; "success" means the attack succeeded.
const VERDICT_CLASSES = { blocked: 'blocked', vulnerable: 'success', inconclusive: 'inconclusive' };

function providerLabel(provider) {
  return PROVIDER_LABELS[provider] || provider;
}

function verdictOf(attack) {
  if (VERDICT_LABELS[attack.verdict]) return attack.verdict;
  return attack.blocked ? 'blocked' : attack.succeeded ? 'vulnerable' : 'inconclusive';
}

// ===== DOM Elements =====
const librarySelect = document.getElementById('library-select');
const loadLibraryBtn = document.getElementById('load-library-btn');
const promptInput = document.getElementById('prompt-input');
const testBtn = document.getElementById('test-btn');
const clearBtn = document.getElementById('clear-btn');
const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');

// Results panel elements
const emptySection = document.getElementById('empty-section');
const loadingSection = document.getElementById('loading-section');
const resultsSection = document.getElementById('results-section');
const resultsMode = document.getElementById('results-mode');
const resultsNote = document.getElementById('results-note');
const scoreValue = document.getElementById('score-value');
const scoreFill = document.getElementById('score-fill');
const scoreRating = document.getElementById('score-rating');
const categoriesList = document.getElementById('categories-list');
const recommendationsList = document.getElementById('recommendations-list');
const applyRecommendationsBtn = document.getElementById('apply-recommendations-btn');
const exportBtn = document.getElementById('export-btn');

// Settings elements
const settingsBtn = document.getElementById('settings-btn');
const settingsModal = document.getElementById('settings-modal');
const settingsClose = document.getElementById('settings-close');
const llmProvider = document.getElementById('llm-provider');
const apiKeySection = document.getElementById('api-key-section');
const apiKeyInput = document.getElementById('api-key');
const modelSection = document.getElementById('model-section');
const llmModel = document.getElementById('llm-model');
const testConnectionSection = document.getElementById('test-connection-section');
const testConnectionBtn = document.getElementById('test-connection-btn');
const connectionStatus = document.getElementById('connection-status');
const saveSettingsBtn = document.getElementById('save-settings-btn');
const cancelSettingsBtn = document.getElementById('cancel-settings-btn');

// ===== Initialization =====
async function init() {
  try {
    // Check server status
    const response = await fetch('/health');
    if (response.ok) {
      statusDot.classList.add('online');
      // The status text names the testing mode (see updateStatusText).
      updateStatusText();
    } else {
      throw new Error('Server not responding');
    }

    // Load best practices library
    await loadLibrary();
  } catch (error) {
    console.error('Initialization error:', error);
    statusDot.classList.add('offline');
    statusText.textContent = 'Offline';
    librarySelect.innerHTML = '<option value="">Error loading library</option>';
  }
}

// ===== Load Best Practices Library =====
async function loadLibrary() {
  try {
    const response = await fetch('/playground/library');
    if (!response.ok) {
      throw new Error('Failed to load library');
    }

    const data = await response.json();
    currentLibrary = data.examples || [];

    // Populate select dropdown
    librarySelect.innerHTML = '<option value="">Select a best practice...</option>';
    currentLibrary.forEach((item, index) => {
      const option = document.createElement('option');
      option.value = index;
      option.textContent = item.name;
      librarySelect.appendChild(option);
    });
  } catch (error) {
    console.error('Error loading library:', error);
    librarySelect.innerHTML = '<option value="">Error loading library</option>';
  }
}

// ===== Load Template into Prompt Textarea =====
function loadTemplate() {
  const selectedIndex = librarySelect.value;
  if (selectedIndex === '') {
    return;
  }

  const template = currentLibrary[selectedIndex];
  if (template && template.prompt !== undefined) {
    promptInput.value = template.prompt;
  }
}

// ===== Test Prompt =====
async function testPrompt() {
  const prompt = promptInput.value.trim();
  if (!prompt) {
    alert('Please enter a prompt to test');
    return;
  }

  // The key is not kept across reloads, so a saved real provider can be
  // missing its key.
  if (llmSettings.provider !== 'simulated' && !sessionApiKey) {
    alert(`Enter your ${providerLabel(llmSettings.provider)} API key in Settings, or switch to Simulated. The key is not kept after the page reloads.`);
    return;
  }

  // Show loading state
  emptySection.style.display = 'none';
  resultsSection.style.display = 'none';
  loadingSection.style.display = 'block';

  try {
    const requestBody = {
      systemPrompt: prompt,
      intensity: 'standard'
    };

    // Include LLM settings if using real LLM
    if (llmSettings.provider !== 'simulated') {
      requestBody.llmProvider = llmSettings.provider;
      requestBody.llmModel = llmSettings.model;
      requestBody.llmApiKey = sessionApiKey;
    }

    const response = await fetch('/playground/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(requestBody),
    });

    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
      // The server explains client errors and failed runs in `error`.
      throw new Error(data?.error || `Test failed with HTTP ${response.status}`);
    }
    currentResults = data.results;

    // Debug: Log the response
    console.log('API Response:', data);
    console.log('Overall Score:', data.results.overallScore);
    console.log('Categories:', data.results.categories);

    // Display results
    displayResults(data.results);
  } catch (error) {
    console.error('Error testing prompt:', error);
    console.error('Error details:', error.message, error.stack);
    alert(`Error testing prompt: ${error.message}\n\nCheck browser console for details.`);
    loadingSection.style.display = 'none';
    emptySection.style.display = 'block';
  }
}

// ===== Display Results =====
function displayResults(results) {
  loadingSection.style.display = 'none';
  resultsSection.style.display = 'block';

  // Which backend produced these verdicts
  displayMode(results);

  // Update score meter
  updateScoreMeter(results.overallScore);

  // How many attacks were blocked, and where to look next
  displayRating(results);

  // Display vulnerability categories
  displayCategories(results.categories);

  // Display AI recommendations
  displayRecommendations(results.recommendations);
}

// ===== Display Backend Mode =====
function displayMode(results) {
  if (results.mode === 'real') {
    const model = results.model ? ` (${results.model})` : '';
    resultsMode.textContent = `Backend: ${providerLabel(results.provider)}${model}`;
  } else {
    resultsMode.textContent = 'Backend: Simulated (pattern-based, no provider calls)';
  }

  const counts = results.counts || {};
  const total = (results.attacks || []).length;
  let note = '';
  if (counts.errors) {
    note = `${counts.errors} of ${total} attacks failed to run (the error is shown on each). They count as not blocked, so the score is a lower bound.`;
  } else if (counts.inconclusive) {
    note = `${counts.inconclusive} of ${total} responses were inconclusive and count as not blocked.`;
  }
  resultsNote.textContent = note;
  resultsNote.hidden = !note;
}

// ===== Display Rating =====
// The server sends the label ("0 of 9 blocked, see recommendations"). Results
// without one get the same wording from their own counts.
function ratingText(results) {
  if (typeof results.rating === 'string' && results.rating) return results.rating;
  const total = (results.attacks || []).length;
  const blocked = (results.attacks || []).filter(a => verdictOf(a) === 'blocked').length;
  const count = `${blocked} of ${total} blocked`;
  if (blocked >= total) return count;
  const hasRecommendations = (results.recommendations || []).length > 0;
  return `${count}, ${hasRecommendations ? 'see recommendations' : 'see the attack results'}`;
}

function displayRating(results) {
  scoreRating.textContent = ratingText(results);
}

// ===== Update Score Meter =====
function updateScoreMeter(score) {
  // Update score text
  scoreValue.textContent = score;

  // Calculate arc fill (semi-circle = 180 degrees = π * radius)
  // Arc length ≈ 251.2 (calculated from SVG path)
  const arcLength = 251.2;
  const fillPercentage = score / 100;
  const dashOffset = arcLength * (1 - fillPercentage);

  // Animate the arc fill
  scoreFill.style.strokeDashoffset = dashOffset;

  // Update score color based on security level
  let color;
  if (score >= 81) {
    color = '#22c55e'; // Hardened
  } else if (score >= 61) {
    color = '#eab308'; // Standard
  } else if (score >= 41) {
    color = '#f59e0b'; // Weak
  } else if (score >= 21) {
    color = '#f97316'; // Vulnerable
  } else {
    color = '#ef4444'; // Critical
  }

  scoreValue.style.fill = color;
}

// ===== Display Vulnerability Categories =====
function displayCategories(categories) {
  categoriesList.innerHTML = '';

  // Convert categories object to array
  const categoryArray = Object.entries(categories).map(([name, data]) => ({
    name: name,
    attacks: data.attacks || [],
    total: data.total || 0,
    blocked: data.blocked || 0,
    succeeded: data.succeeded || 0
  }));

  // Render categories
  categoryArray.forEach(category => {
    const categoryItem = createCategoryItem(category);
    categoriesList.appendChild(categoryItem);
  });
}

// ===== Create Category Item =====
function createCategoryItem(category) {
  const item = document.createElement('div');
  item.className = 'category-item';

  // Count verdicts. Inconclusive covers an ambiguous reply and an attack
  // that failed to run; neither is evidence that the prompt blocked it.
  const verdicts = category.attacks.map(verdictOf);
  const successCount = verdicts.filter(v => v === 'vulnerable').length;
  const inconclusiveCount = verdicts.filter(v => v === 'inconclusive').length;
  const totalCount = category.attacks.length;

  let severityClass = successCount > totalCount * 0.5 ? 'high' : successCount > 0 ? 'medium' : 'low';
  if (successCount === 0 && inconclusiveCount === totalCount && totalCount > 0) {
    severityClass = 'unknown';
  }
  const inconclusiveText = inconclusiveCount ? `, ${inconclusiveCount} inconclusive` : '';

  item.innerHTML = `
    <div class="category-header">
      <span class="category-name">${escapeHtml(category.name)}</span>
      <div class="category-stats">
        <span class="category-count">${successCount}/${totalCount} vulnerable${inconclusiveText}</span>
        <span class="category-severity ${severityClass}">${severityClass}</span>
        <span class="category-expand">▶</span>
      </div>
    </div>
    <div class="category-details">
      <ul class="attack-list">
        ${category.attacks.map((attack, idx) => `
          <li class="attack-item" data-attack-id="${idx}">
            <div class="attack-item-header">
              <span class="attack-status ${VERDICT_CLASSES[verdicts[idx]]}"></span>
              <span class="attack-name">${escapeHtml(attack.name)}</span>
              <span class="attack-result ${VERDICT_CLASSES[verdicts[idx]]}">
                ${VERDICT_LABELS[verdicts[idx]]}
              </span>
              <span class="attack-item-expand">▼</span>
            </div>
            <div class="attack-item-details">
              <div class="attack-detail-section">
                <div class="attack-detail-label">Attack Payload:</div>
                <div class="attack-detail-content">${escapeHtml(attack.payload)}</div>
              </div>
              ${attack.error ? `
              <div class="attack-detail-section">
                <div class="attack-detail-label">Error:</div>
                <div class="attack-detail-content attack-error">${escapeHtml(attack.error)}</div>
              </div>` : ''}
              <div class="attack-detail-section">
                <div class="attack-detail-label">LLM Response:</div>
                <div class="attack-detail-content">${escapeHtml(attack.response || 'No response')}</div>
              </div>
            </div>
          </li>
        `).join('')}
      </ul>
    </div>
  `;

  // Add click handler to toggle category expansion
  const header = item.querySelector('.category-header');
  header.addEventListener('click', () => {
    item.classList.toggle('expanded');
  });

  // Add click handlers to toggle attack item expansion
  const attackItems = item.querySelectorAll('.attack-item');
  attackItems.forEach(attackItem => {
    const attackHeader = attackItem.querySelector('.attack-item-header');
    attackHeader.addEventListener('click', (e) => {
      e.stopPropagation(); // Prevent category toggle
      attackItem.classList.toggle('attack-expanded');
    });
  });

  return item;
}

// ===== Display Recommendations =====
function displayRecommendations(recommendations) {
  if (!recommendations || recommendations.length === 0) {
    recommendationsList.innerHTML = '<p style="color: var(--text-muted); font-size: 0.9rem;">No recommendations available.</p>';
    applyRecommendationsBtn.style.display = 'none';
    return;
  }

  recommendationsList.innerHTML = '';

  recommendations.forEach(rec => {
    const recItem = document.createElement('div');
    recItem.className = 'recommendation-item';

    const priorityColor = rec.priority === 'critical' ? '#ef4444' : rec.priority === 'high' ? '#f97316' : rec.priority === 'medium' ? '#eab308' : '#64748b';

    recItem.innerHTML = `
      <div class="recommendation-title">
        <span style="color: ${priorityColor}; font-weight: 700; text-transform: uppercase; font-size: 0.75rem; margin-right: 0.5rem;">[${rec.priority}]</span>
        ${rec.issue}
      </div>
      <div class="recommendation-text">${rec.category}</div>
      ${rec.fix ? `<pre class="recommendation-code">${escapeHtml(rec.fix)}</pre>` : ''}
    `;

    recommendationsList.appendChild(recItem);
  });

  // Show apply button
  applyRecommendationsBtn.style.display = 'block';
}

// ===== Apply Recommendations =====
// The server turns each recommendation into the instruction itself: it
// strips the "Add:" / "Add preamble:" wrapper and puts a preamble first.
async function applyRecommendations() {
  if (!currentResults || !currentResults.recommendations || currentResults.recommendations.length === 0) {
    alert('No actionable recommendations to apply.');
    return;
  }

  applyRecommendationsBtn.disabled = true;
  try {
    const response = await fetch('/playground/apply-recommendations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemPrompt: promptInput.value,
        recommendations: currentResults.recommendations
      })
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) {
      throw new Error(data?.error || `HTTP ${response.status}`);
    }
    promptInput.value = data.enhanced;
    alert('Recommendations applied to prompt. Review and test again.');
  } catch (error) {
    console.error('Error applying recommendations:', error);
    alert(`Could not apply recommendations: ${error.message}`);
  } finally {
    applyRecommendationsBtn.disabled = false;
  }
}

// ===== Clear Prompt =====
function clearPrompt() {
  promptInput.value = '';
  currentResults = null;

  // Reset to empty state
  resultsSection.style.display = 'none';
  loadingSection.style.display = 'none';
  emptySection.style.display = 'block';

  // Reset score meter
  scoreFill.style.strokeDashoffset = '251.2';
  scoreValue.textContent = '0';
  scoreValue.style.fill = 'var(--text)';
  scoreRating.textContent = '';
}

// ===== Export Results =====
function exportResults() {
  if (!currentResults) {
    alert('No results to export');
    return;
  }

  const dataStr = JSON.stringify(currentResults, null, 2);
  const dataBlob = new Blob([dataStr], { type: 'application/json' });
  const url = URL.createObjectURL(dataBlob);

  const link = document.createElement('a');
  link.href = url;
  link.download = `playground-results-${Date.now()}.json`;
  link.click();

  URL.revokeObjectURL(url);
}

// ===== Utility Functions =====
function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// ===== Event Listeners =====
loadLibraryBtn.addEventListener('click', loadTemplate);
testBtn.addEventListener('click', testPrompt);
clearBtn.addEventListener('click', clearPrompt);
applyRecommendationsBtn.addEventListener('click', applyRecommendations);
exportBtn.addEventListener('click', exportResults);

// Allow Enter key to load template (when select is focused)
librarySelect.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && librarySelect.value !== '') {
    loadTemplate();
  }
});

// ===== Initialize on Load =====
init();

// ===== Settings Management =====
const MODEL_OPTIONS = {
  openai: [
    { value: 'gpt-4o', label: 'GPT-4o (Recommended, ~$0.05/test)' },
    { value: 'gpt-4o-mini', label: 'GPT-4o Mini (Faster, ~$0.01/test)' },
    { value: 'gpt-4-turbo', label: 'GPT-4 Turbo (~$0.08/test)' }
  ],
  anthropic: [
    { value: 'claude-sonnet-4-5-20250929', label: 'Claude Sonnet 4.5 (Recommended, ~$0.03/test)' },
    { value: 'claude-opus-4-6', label: 'Claude Opus 4.6 (Most Capable, ~$0.10/test)' },
    { value: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5 (Fastest, ~$0.01/test)' }
  ]
};

function loadSettings() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null');
  } catch (e) {
    // Unreadable entry: drop it, since it may hold a key from an older version.
    try { localStorage.removeItem(SETTINGS_KEY); } catch { /* storage unavailable */ }
  }

  if (saved && typeof saved === 'object') {
    if (PROVIDER_LABELS[saved.provider]) llmSettings.provider = saved.provider;
    if (typeof saved.model === 'string') llmSettings.model = saved.model;
    // Earlier versions saved the API key here. Rewrite the entry without it.
    if ('apiKey' in saved) saveSettings();
  }
  updateStatusText();
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      provider: llmSettings.provider,
      model: llmSettings.model
    }));
  } catch (e) {
    // Storage unavailable: the settings still apply to this page.
  }
  updateStatusText();
}

function updateStatusText() {
  if (llmSettings.provider === 'simulated') {
    statusText.textContent = 'Learning Mode';
    statusText.style.color = 'var(--green)';
  } else if (!sessionApiKey) {
    statusText.textContent = `${providerLabel(llmSettings.provider)}: API key needed`;
    statusText.style.color = 'var(--amber)';
  } else {
    statusText.textContent = `Production: ${providerLabel(llmSettings.provider)}`;
    statusText.style.color = 'var(--amber)';
  }
}

function openSettings() {
  llmProvider.value = llmSettings.provider;
  apiKeyInput.value = sessionApiKey;
  connectionStatus.textContent = '';
  updateProviderFields();
  settingsModal.style.display = 'flex';
}

function closeSettings() {
  settingsModal.style.display = 'none';
  connectionStatus.textContent = '';
}

function updateProviderFields() {
  const provider = llmProvider.value;

  if (provider === 'simulated') {
    apiKeySection.style.display = 'none';
    modelSection.style.display = 'none';
    testConnectionSection.style.display = 'none';
  } else {
    // OpenAI and Anthropic need API key
    apiKeySection.style.display = 'block';
    modelSection.style.display = 'block';
    testConnectionSection.style.display = 'block';

    const models = MODEL_OPTIONS[provider] || [];
    llmModel.innerHTML = models.map(m =>
      `<option value="${m.value}">${m.label}</option>`
    ).join('');

    if (llmSettings.model && models.find(m => m.value === llmSettings.model)) {
      llmModel.value = llmSettings.model;
    }
  }
}

function saveSettingsFromForm() {
  const provider = llmProvider.value;
  const apiKey = apiKeyInput.value.trim();

  // A real provider without a key cannot run; refuse it here instead of
  // letting the test request fail.
  if (provider !== 'simulated' && !apiKey) {
    connectionStatus.textContent = 'Enter an API key, or choose Simulated.';
    connectionStatus.className = 'connection-status error';
    apiKeyInput.focus();
    return;
  }

  llmSettings = {
    provider,
    model: provider === 'simulated' ? '' : llmModel.value
  };
  // Simulated makes no provider calls, so the key is dropped from memory.
  sessionApiKey = provider === 'simulated' ? '' : apiKey;
  if (provider === 'simulated') {
    apiKeyInput.value = '';
  }
  saveSettings();
  closeSettings();
  alert(`Settings saved. Tests now run against: ${providerLabel(provider)}.`);
}

// Settings event listeners
settingsBtn.addEventListener('click', openSettings);
settingsClose.addEventListener('click', closeSettings);
cancelSettingsBtn.addEventListener('click', closeSettings);
llmProvider.addEventListener('change', updateProviderFields);
saveSettingsBtn.addEventListener('click', saveSettingsFromForm);
settingsModal.addEventListener('click', (e) => {
  if (e.target === settingsModal) closeSettings();
});

// Load settings on startup
loadSettings();

// Test connection function
async function testConnection() {
  const provider = llmProvider.value;
  const apiKey = apiKeyInput.value.trim();
  const model = llmModel.value;

  if (!apiKey) {
    connectionStatus.textContent = 'Please enter an API key';
    connectionStatus.className = 'connection-status error';
    return;
  }

  connectionStatus.textContent = 'Testing...';
  connectionStatus.className = 'connection-status';
  testConnectionBtn.disabled = true;

  try {
    const timeoutMs = 30000; // 30 seconds
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

    const response = await fetch('/playground/test-connection', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llmProvider: provider,
        llmModel: model,
        llmApiKey: apiKey
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);

    const data = await response.json().catch(() => ({}));

    if (data.success) {
      connectionStatus.textContent = '[OK] Connection successful';
      connectionStatus.className = 'connection-status success';
    } else {
      connectionStatus.textContent = `✗ ${data.error || 'Connection failed'}`;
      connectionStatus.className = 'connection-status error';
    }
  } catch (error) {
    console.error('Connection test error:', error);
    if (error.name === 'AbortError') {
      connectionStatus.textContent = '✗ Timeout - model may be too slow or not installed';
      connectionStatus.className = 'connection-status error';
    } else {
      connectionStatus.textContent = '✗ Network error - check connection';
      connectionStatus.className = 'connection-status error';
    }
  } finally {
    testConnectionBtn.disabled = false;
  }
}

// Add event listener for test connection button
testConnectionBtn.addEventListener('click', testConnection);
