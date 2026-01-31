import { useState, useEffect, useRef, useCallback } from 'react';
import './App.css';

const API_URL = import.meta.env.PROD ? '/api' : 'http://localhost:3001/api';

function App() {
  const [accounts, setAccounts] = useState([]);
  const [tabs, setTabs] = useState([]);
  const [activeTabId, setActiveTabId] = useState(null);
  const [tabData, setTabData] = useState({});
  const [checkingAll, setCheckingAll] = useState(false);
  const [accountStatuses, setAccountStatuses] = useState({});
  const [uploading, setUploading] = useState(false);
  const [globalError, setGlobalError] = useState(null);
  const [settings, setSettings] = useState({
    autoRefreshOnTabSwitch: false
  });
  const [searchQuery, setSearchQuery] = useState('');
  const fileInputRef = useRef(null);

  useEffect(() => {
    fetchAccounts();
  }, []);

  const fetchAccounts = async () => {
    try {
      const res = await fetch(`${API_URL}/accounts`);
      const data = await res.json();
      setAccounts(data);
      setAccountStatuses({});
    } catch (err) {
      setGlobalError('Failed to load accounts');
    }
  };

  const handleFileUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);
    setGlobalError(null);

    try {
      const content = await file.text();
      const res = await fetch(`${API_URL}/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content })
      });

      const data = await res.json();
      if (data.error) {
        setGlobalError(data.error);
      } else {
        await fetchAccounts();
        setTabs([]);
        setActiveTabId(null);
        setTabData({});
      }
    } catch (err) {
      setGlobalError('Failed to upload file');
    }

    setUploading(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const checkAllAccounts = async () => {
    setCheckingAll(true);
    try {
      const res = await fetch(`${API_URL}/check-all`);
      const data = await res.json();
      const statuses = {};
      data.forEach(item => {
        statuses[item.id] = {
          status: item.status,
          scope: item.scope,
          error: item.error
        };
      });
      setAccountStatuses(statuses);
    } catch (err) {
      setGlobalError('Failed to check accounts');
    }
    setCheckingAll(false);
  };

  const openAccountTab = useCallback(async (account) => {
    const existingTab = tabs.find(t => t.accountId === account.id);

    if (existingTab) {
      setActiveTabId(existingTab.id);
      if (settings.autoRefreshOnTabSwitch) {
        refreshTabEmails(existingTab.id, account);
      }
      return;
    }

    const newTab = {
      id: `tab-${account.id}-${Date.now()}`,
      accountId: account.id,
      email: account.email
    };

    setTabs(prev => [...prev, newTab]);
    setActiveTabId(newTab.id);

    setTabData(prev => ({
      ...prev,
      [newTab.id]: {
        loading: true,
        emails: [],
        selectedEmail: null,
        emailContent: null,
        loadingEmail: false,
        error: null,
        lastRefresh: null
      }
    }));

    try {
      const res = await fetch(`${API_URL}/accounts/${account.id}/emails?limit=50`);
      const data = await res.json();

      const emails = data.emails || [];

      setTabData(prev => ({
        ...prev,
        [newTab.id]: {
          ...prev[newTab.id],
          loading: false,
          emails: emails,
          error: data.error || null,
          lastRefresh: new Date()
        }
      }));

      // Auto-load first email content
      if (emails.length > 0) {
        const firstEmail = emails[0];

        // Set selected email and start loading
        setTabData(prev => ({
          ...prev,
          [newTab.id]: {
            ...prev[newTab.id],
            selectedEmail: firstEmail,
            loadingEmail: true
          }
        }));

        // Fetch email content
        try {
          const contentRes = await fetch(`${API_URL}/accounts/${account.id}/emails/${firstEmail.id}?folder=${firstEmail.folder}`);
          const contentData = await contentRes.json();

          setTabData(prev => ({
            ...prev,
            [newTab.id]: {
              ...prev[newTab.id],
              loadingEmail: false,
              emailContent: contentData.error ? null : contentData,
              error: contentData.error || prev[newTab.id]?.error
            }
          }));
        } catch (contentErr) {
          setTabData(prev => ({
            ...prev,
            [newTab.id]: {
              ...prev[newTab.id],
              loadingEmail: false,
              error: 'Failed to load email content'
            }
          }));
        }
      }
    } catch (err) {
      setTabData(prev => ({
        ...prev,
        [newTab.id]: {
          ...prev[newTab.id],
          loading: false,
          error: 'Failed to fetch emails'
        }
      }));
    }
  }, [tabs, settings.autoRefreshOnTabSwitch]);

  const refreshTabEmails = async (tabId, account) => {
    const tab = tabs.find(t => t.id === tabId);
    if (!tab) return;

    const acc = account || accounts.find(a => a.id === tab.accountId);
    if (!acc) return;

    setTabData(prev => ({
      ...prev,
      [tabId]: {
        ...prev[tabId],
        loading: true
      }
    }));

    try {
      const res = await fetch(`${API_URL}/accounts/${acc.id}/emails?limit=50`);
      const data = await res.json();

      setTabData(prev => ({
        ...prev,
        [tabId]: {
          ...prev[tabId],
          loading: false,
          emails: data.emails || [],
          error: data.error || null,
          lastRefresh: new Date()
        }
      }));
    } catch (err) {
      setTabData(prev => ({
        ...prev,
        [tabId]: {
          ...prev[tabId],
          loading: false,
          error: 'Failed to refresh emails'
        }
      }));
    }
  };

  const closeTab = (tabId, e) => {
    e?.stopPropagation();

    setTabs(prev => {
      const newTabs = prev.filter(t => t.id !== tabId);

      if (activeTabId === tabId && newTabs.length > 0) {
        const closedIndex = prev.findIndex(t => t.id === tabId);
        const newActiveIndex = Math.min(closedIndex, newTabs.length - 1);
        setActiveTabId(newTabs[newActiveIndex].id);
      } else if (newTabs.length === 0) {
        setActiveTabId(null);
      }

      return newTabs;
    });

    setTabData(prev => {
      const newData = { ...prev };
      delete newData[tabId];
      return newData;
    });
  };

  const switchTab = (tabId) => {
    if (activeTabId === tabId) return;

    setActiveTabId(tabId);

    if (settings.autoRefreshOnTabSwitch) {
      const tab = tabs.find(t => t.id === tabId);
      if (tab) {
        refreshTabEmails(tabId);
      }
    }
  };

  const closeAllTabs = () => {
    setTabs([]);
    setActiveTabId(null);
    setTabData({});
  };

  const fetchEmailContent = async (tabId, email) => {
    const currentData = tabData[tabId];
    if (!currentData) return;

    if (currentData.selectedEmail?.id === email.id &&
        currentData.selectedEmail?.folder === email.folder) {
      return;
    }

    const tab = tabs.find(t => t.id === tabId);
    if (!tab) return;

    setTabData(prev => ({
      ...prev,
      [tabId]: {
        ...prev[tabId],
        selectedEmail: email,
        loadingEmail: true,
        emailContent: null
      }
    }));

    try {
      const res = await fetch(`${API_URL}/accounts/${tab.accountId}/emails/${email.id}?folder=${email.folder}`);
      const data = await res.json();

      setTabData(prev => ({
        ...prev,
        [tabId]: {
          ...prev[tabId],
          loadingEmail: false,
          emailContent: data.error ? null : data,
          error: data.error || null
        }
      }));
    } catch (err) {
      setTabData(prev => ({
        ...prev,
        [tabId]: {
          ...prev[tabId],
          loadingEmail: false,
          error: 'Failed to fetch email content'
        }
      }));
    }
  };

  const getStatusIndicator = (accountId) => {
    const statusInfo = accountStatuses[accountId];
    if (!statusInfo) return 'neutral';
    if (statusInfo.status === 'valid') return 'valid';
    if (statusInfo.status === 'invalid') return 'invalid';
    return 'neutral';
  };

  const formatDate = (dateString) => {
    if (!dateString) return '';
    const date = new Date(dateString);
    const now = new Date();
    const isToday = date.toDateString() === now.toDateString();

    if (isToday) {
      return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    }

    const yesterday = new Date(now);
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) {
      return 'Yesterday';
    }

    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  const formatFullDate = (dateString) => {
    if (!dateString) return '';
    return new Date(dateString).toLocaleString([], {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const parseFrom = (from) => {
    if (!from) return { name: 'Unknown', email: '' };
    const match = from.match(/^"?([^"<]+)"?\s*<?([^>]*)>?$/);
    if (match) {
      return { name: match[1].trim(), email: match[2].trim() };
    }
    return { name: from, email: '' };
  };

  const extractVerificationCodes = (text, html) => {
    if (!text && !html) return [];

    const codes = [];
    const seen = new Set();
    const content = (text || '') + ' ' + (html || '');

    // Clean HTML tags for text analysis
    const cleanText = content.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');

    // Patterns with context keywords (high confidence)
    const contextPatterns = [
      // English patterns
      /(?:verification|verify|confirmation|confirm|security|auth|otp|code|pin|token|passcode)[\s:]*[:\-]?\s*["\']?(\d{4,8})["\']?/gi,
      /(?:your|the)\s+(?:code|otp|pin)[\s:]*[:\-]?\s*["\']?(\d{4,8})["\']?/gi,
      /(?:code|otp|pin)\s+(?:is|:)\s*["\']?(\d{4,8})["\']?/gi,
      /(?:enter|use|input)\s+(?:code|otp)?\s*[:\-]?\s*["\']?(\d{4,8})["\']?/gi,
      // Vietnamese patterns
      /(?:mã|ma)\s*(?:xác\s*thực|xac\s*thuc|xác\s*nhận|xac\s*nhan|otp|pin)[\s:]*[:\-]?\s*["\']?(\d{4,8})["\']?/gi,
      /(?:mã|ma)\s*(?:của\s*bạn|cua\s*ban)[\s:]*[:\-]?\s*["\']?(\d{4,8})["\']?/gi,
      // Generic "code is X" patterns
      /[:：]\s*(\d{4,8})\b/g,
      // Codes in styled elements (often verification codes are highlighted)
      /font-size:\s*\d+px[^>]*>[\s]*(\d{4,8})[\s]*</gi,
      /style="[^"]*(?:font-size|color)[^"]*"[^>]*>[\s]*(\d{4,8})[\s]*</gi,
    ];

    // Extract codes with context
    for (const pattern of contextPatterns) {
      let match;
      while ((match = pattern.exec(cleanText)) !== null) {
        const code = match[1];
        if (code && !seen.has(code) && code.length >= 4 && code.length <= 8) {
          // Filter out common false positives (years, ports, etc.)
          const num = parseInt(code);
          if (num > 999 && !(num >= 1900 && num <= 2100) && !/^0+$/.test(code)) {
            codes.push({ code, confidence: 'high' });
            seen.add(code);
          }
        }
      }
    }

    // Alphanumeric codes (medium confidence)
    const alphanumericPatterns = [
      /\b([A-Z0-9]{6,10})\b/g,  // Like "ABC123DEF"
      /\b([A-Z]{2,4}[\-\s]?\d{4,6})\b/gi,  // Like "AB-123456"
      /\b(\d{3,4}[\-\s]\d{3,4})\b/g,  // Like "123-456" or "1234 5678"
    ];

    for (const pattern of alphanumericPatterns) {
      let match;
      const testText = cleanText;
      while ((match = pattern.exec(testText)) !== null) {
        const code = match[1].replace(/[\s\-]/g, '');
        // Only add if it looks like a code (mixed or all digits, not a word)
        if (code && !seen.has(code) && /\d/.test(code) && code.length >= 4 && code.length <= 10) {
          // Check if it's near context keywords
          const surroundingText = cleanText.substring(
            Math.max(0, match.index - 50),
            Math.min(cleanText.length, match.index + match[0].length + 20)
          ).toLowerCase();

          if (/code|otp|pin|verify|mã|xác|token|passcode/.test(surroundingText)) {
            codes.push({ code, confidence: 'medium' });
            seen.add(code);
          }
        }
      }
    }

    // Standalone 6-digit codes (common OTP format) - lower confidence
    const sixDigitPattern = /\b(\d{6})\b/g;
    let match;
    while ((match = sixDigitPattern.exec(cleanText)) !== null) {
      const code = match[1];
      if (!seen.has(code)) {
        const num = parseInt(code);
        // Filter years and obvious non-codes
        if (!(num >= 190000 && num <= 210000) && !/^0+$/.test(code) && !/^(.)\1+$/.test(code)) {
          // Check surrounding context
          const surroundingText = cleanText.substring(
            Math.max(0, match.index - 100),
            Math.min(cleanText.length, match.index + 100)
          ).toLowerCase();

          // Boost if near relevant keywords
          if (/verify|code|otp|valid|minute|expire|mã|xác/.test(surroundingText)) {
            codes.push({ code, confidence: 'medium' });
            seen.add(code);
          }
        }
      }
    }

    // Sort by confidence and return unique codes
    const priorityOrder = { high: 0, medium: 1, low: 2 };
    return codes.sort((a, b) => priorityOrder[a.confidence] - priorityOrder[b.confidence]);
  };

  const copyToClipboard = async (text, setCopied) => {
    try {
      await navigator.clipboard.writeText(text);
      if (setCopied) {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      }
      return true;
    } catch (err) {
      console.error('Failed to copy:', err);
      return false;
    }
  };

  const validCount = Object.values(accountStatuses).filter(s => s.status === 'valid').length;
  const invalidCount = Object.values(accountStatuses).filter(s => s.status === 'invalid').length;

  const activeTab = tabs.find(t => t.id === activeTabId);
  const activeTabData = activeTabId ? tabData[activeTabId] : null;

  const getUnreadCount = (tabId) => {
    const data = tabData[tabId];
    if (!data || !data.emails) return 0;
    return data.emails.filter(e => !e.isRead).length;
  };

  return (
    <div className="app">
      {/* Header */}
      <header className="header">
        <h1 className="logo">Hotmail Checker</h1>
        <div className="header-actions">
          <label className="auto-refresh-toggle">
            <input
              type="checkbox"
              checked={settings.autoRefreshOnTabSwitch}
              onChange={(e) => setSettings(prev => ({ ...prev, autoRefreshOnTabSwitch: e.target.checked }))}
            />
            <span>Auto-refresh</span>
          </label>
          <input
            type="file"
            accept=".txt"
            ref={fileInputRef}
            onChange={handleFileUpload}
            hidden
          />
          <button
            className="btn btn-ghost"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploading}
          >
            {uploading ? 'Uploading...' : 'Upload TXT'}
          </button>
          <button
            className="btn btn-primary"
            onClick={checkAllAccounts}
            disabled={checkingAll || accounts.length === 0}
          >
            {checkingAll ? 'Checking...' : 'Check All'}
          </button>
        </div>
      </header>

      {/* Stats */}
      {Object.keys(accountStatuses).length > 0 && (
        <div className="stats">
          <span className="stat valid">{validCount} Valid</span>
          <span className="stat invalid">{invalidCount} Invalid</span>
          <span className="stat total">{accounts.length} Total</span>
        </div>
      )}

      {globalError && <div className="global-error">{globalError}</div>}

      {/* Main Layout */}
      <div className="layout">
        {/* Sidebar - Account List */}
        <aside className="sidebar">
          <div className="sidebar-title">
            Accounts <span className="count">{accounts.length}</span>
          </div>

          {accounts.length > 0 && (
            <div className="search-box">
              <input
                type="text"
                placeholder="Search accounts..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
              {searchQuery && (
                <button
                  className="search-clear"
                  onClick={() => setSearchQuery('')}
                >
                  ×
                </button>
              )}
            </div>
          )}

          {accounts.length === 0 ? (
            <div className="empty">
              <p>No accounts</p>
              <span>Upload a TXT file</span>
            </div>
          ) : (
            <div className="account-list">
              {accounts
                .filter(account =>
                  account.email.toLowerCase().includes(searchQuery.toLowerCase())
                )
                .map(account => {
                const hasTab = tabs.some(t => t.accountId === account.id);
                return (
                  <div
                    key={account.id}
                    className={`account ${hasTab ? 'has-tab' : ''}`}
                    onClick={() => openAccountTab(account)}
                  >
                    <span className={`dot ${getStatusIndicator(account.id)}`} />
                    <span className="email">{account.email}</span>
                  </div>
                );
              })}
            </div>
          )}
        </aside>

        {/* Main Content Area */}
        <div className="main-content">
          {/* Tab Bar */}
          {tabs.length > 0 && (
            <div className="tab-bar">
              <div className="tabs-container">
                {tabs.map(tab => {
                  const unreadCount = getUnreadCount(tab.id);
                  return (
                    <div
                      key={tab.id}
                      className={`tab ${tab.id === activeTabId ? 'active' : ''}`}
                      onClick={() => switchTab(tab.id)}
                    >
                      <span className="tab-email">{tab.email.split('@')[0]}</span>
                      {unreadCount > 0 && (
                        <span className="tab-badge">{unreadCount}</span>
                      )}
                      <button
                        className="tab-close"
                        onClick={(e) => closeTab(tab.id, e)}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                className="btn-close-all"
                onClick={closeAllTabs}
                title="Close all tabs"
              >
                Close All
              </button>
            </div>
          )}

          {/* Tab Content */}
          <div className="tab-content">
            {!activeTab ? (
              <div className="empty large">
                <p>Select an account</p>
                <span>Click on an account to open a new tab</span>
              </div>
            ) : (
              <div className="email-workspace">
                {/* Email List */}
                <section className="email-list-panel">
                  <div className="panel-header">
                    <span className="panel-title">{activeTab.email}</span>
                    <div className="panel-actions">
                      <button
                        className="btn-icon"
                        onClick={() => refreshTabEmails(activeTabId)}
                        disabled={activeTabData?.loading}
                        title="Refresh emails"
                      >
                        <svg className={activeTabData?.loading ? 'spinning' : ''} width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M21 12a9 9 0 11-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/>
                          <path d="M21 3v5h-5"/>
                        </svg>
                      </button>
                    </div>
                  </div>

                  {activeTabData?.error && (
                    <div className="error">{activeTabData.error}</div>
                  )}

                  {activeTabData?.loading && activeTabData?.emails?.length === 0 && (
                    <div className="loading-list">
                      <span className="spinner" />
                      <span>Loading emails...</span>
                    </div>
                  )}

                  {!activeTabData?.loading && activeTabData?.emails?.length === 0 && !activeTabData?.error && (
                    <div className="empty">
                      <p>No emails</p>
                    </div>
                  )}

                  <div className="email-list">
                    {activeTabData?.emails?.map((email) => {
                      const { name } = parseFrom(email.from);
                      const isActive = activeTabData.selectedEmail?.id === email.id &&
                                       activeTabData.selectedEmail?.folder === email.folder;

                      return (
                        <div
                          key={`${email.folder}-${email.id}`}
                          className={`email-item ${isActive ? 'active' : ''} ${!email.isRead ? 'unread' : ''}`}
                          onClick={() => fetchEmailContent(activeTabId, email)}
                        >
                          <div className="email-row">
                            <span className="sender">{name}</span>
                            <span className="date">{formatDate(email.date)}</span>
                          </div>
                          <div className="subject">{email.subject}</div>
                          {email.folder !== 'INBOX' && (
                            <span className="folder-badge">{email.folder}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>

                  {activeTabData?.lastRefresh && (
                    <div className="last-refresh">
                      Last: {activeTabData.lastRefresh.toLocaleTimeString()}
                    </div>
                  )}
                </section>

                {/* Email Content */}
                <section className="email-content-panel">
                  {!activeTabData?.selectedEmail ? (
                    <div className="empty large">
                      <p>Select an email</p>
                      <span>to read content</span>
                    </div>
                  ) : activeTabData?.loadingEmail ? (
                    <div className="loading-content">
                      <span className="spinner large" />
                    </div>
                  ) : activeTabData?.emailContent ? (
                    <div className="email-view">
                      <div className="email-view-header">
                        <h1 className="email-title">{activeTabData.emailContent.subject || '(No Subject)'}</h1>
                        <div className="email-info">
                          <div className="sender-info">
                            <div className="sender-avatar">
                              {(parseFrom(activeTabData.emailContent.from).name || 'U').charAt(0).toUpperCase()}
                            </div>
                            <div className="sender-details">
                              <span className="sender-name">{parseFrom(activeTabData.emailContent.from).name}</span>
                              <span className="sender-email">{parseFrom(activeTabData.emailContent.from).email}</span>
                            </div>
                          </div>
                          <div className="email-date">{formatFullDate(activeTabData.emailContent.date)}</div>
                        </div>
                        <div className="email-to">
                          <span className="to-label">To:</span>
                          <span className="to-value">{activeTabData.emailContent.to}</span>
                        </div>

                        {/* Verification Code Detection */}
                        <VerificationCodeBanner
                          bodyText={activeTabData.emailContent.bodyText}
                          bodyHtml={activeTabData.emailContent.bodyHtml}
                          extractVerificationCodes={extractVerificationCodes}
                          copyToClipboard={copyToClipboard}
                        />
                      </div>
                      <div className="email-body">
                        {activeTabData.emailContent.bodyHtml ? (
                          <iframe
                            srcDoc={createEmailDocument(activeTabData.emailContent.bodyHtml)}
                            title="Email content"
                            sandbox="allow-same-origin"
                          />
                        ) : (
                          <div className="text-body">{activeTabData.emailContent.bodyText}</div>
                        )}
                      </div>
                    </div>
                  ) : null}
                </section>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function createEmailDocument(html) {
  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      width: 100%;
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
      font-size: 14px;
      line-height: 1.6;
      color: #e4e4e7;
      background: #111113;
      padding: 32px;
      word-wrap: break-word;
      overflow-wrap: break-word;
    }
    .email-wrapper {
      max-width: 100%;
      margin: 0 auto;
      display: flex;
      justify-content: center;
    }
    .email-wrapper > * {
      max-width: 100%;
    }
    a {
      color: #818cf8;
    }
    img {
      max-width: 100%;
      height: auto;
    }
    table {
      max-width: 100% !important;
    }
    pre, code {
      background: #18181b;
      border-radius: 4px;
      padding: 2px 6px;
      font-size: 13px;
    }
    blockquote {
      border-left: 3px solid #27272a;
      margin: 16px 0;
      padding-left: 16px;
      color: #a1a1aa;
    }
  </style>
</head>
<body><div class="email-wrapper">${html}</div></body>
</html>`;
}

// Verification Code Banner Component
function VerificationCodeBanner({ bodyText, bodyHtml, extractVerificationCodes, copyToClipboard }) {
  const [copiedCode, setCopiedCode] = useState(null);

  const codes = extractVerificationCodes(bodyText, bodyHtml);

  if (codes.length === 0) return null;

  const handleCopy = async (code) => {
    const success = await copyToClipboard(code);
    if (success) {
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    }
  };

  // Show primary code prominently, others as secondary
  const primaryCode = codes[0];
  const secondaryCodes = codes.slice(1, 3); // Max 2 additional codes

  return (
    <div className="verification-codes">
      <div className="code-primary" onClick={() => handleCopy(primaryCode.code)}>
        <div className="code-info">
          <span className="code-label">Verification Code</span>
          <span className={`code-confidence ${primaryCode.confidence}`}>
            {primaryCode.confidence === 'high' ? 'Detected' : 'Possible'}
          </span>
        </div>
        <div className="code-value">{primaryCode.code}</div>
        <button
          className={`code-copy-btn ${copiedCode === primaryCode.code ? 'copied' : ''}`}
          onClick={(e) => { e.stopPropagation(); handleCopy(primaryCode.code); }}
        >
          {copiedCode === primaryCode.code ? (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M20 6L9 17l-5-5"/>
              </svg>
              Copied!
            </>
          ) : (
            <>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2"/>
                <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1"/>
              </svg>
              Copy
            </>
          )}
        </button>
      </div>

      {secondaryCodes.length > 0 && (
        <div className="codes-secondary">
          {secondaryCodes.map((item, index) => (
            <div
              key={index}
              className="code-secondary"
              onClick={() => handleCopy(item.code)}
            >
              <span className="code-value-small">{item.code}</span>
              <span className={`code-badge ${copiedCode === item.code ? 'copied' : ''}`}>
                {copiedCode === item.code ? 'Copied' : 'Click to copy'}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default App;
