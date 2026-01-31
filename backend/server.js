import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Imap from 'imap';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 3001;

app.use(cors());

// Serve static files from frontend build in production
const frontendDistPath = path.join(__dirname, '..', 'frontend', 'dist');
if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath));
}
app.use(express.json({ limit: '10mb' }));
app.use(express.text({ limit: '10mb' }));

// In-memory storage for uploaded credentials
let uploadedCredentials = null;

// Parse credentials from content string
function parseCredentialsFromContent(content) {
  const lines = content.trim().split('\n');

  return lines.map((line, index) => {
    // Remove line number prefix (e.g., "     1→")
    const cleaned = line.replace(/^\s*\d+[→\t]?/, '').trim();
    if (!cleaned) return null;

    const parts = cleaned.split('|');

    return {
      id: index + 1,
      email: parts[0]?.trim() || '',
      password: parts[1]?.trim() || '',
      refreshToken: parts[2]?.trim() || '',
      clientId: parts[3]?.trim() || ''
    };
  }).filter(cred => cred && cred.email && cred.refreshToken);
}

// Parse hotmail.txt file or use uploaded data
function parseCredentials() {
  if (uploadedCredentials) {
    return uploadedCredentials;
  }

  const filePath = path.join(__dirname, '..', 'hotmail.txt');
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const content = fs.readFileSync(filePath, 'utf-8');
  return parseCredentialsFromContent(content);
}

// Refresh OAuth2 access token using refresh token
async function refreshAccessToken(refreshToken, clientId) {
  const tokenUrl = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/token';

  const params = new URLSearchParams({
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken
  });

  const response = await fetch(tokenUrl, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: params
  });

  const data = await response.json();

  if (data.error) {
    console.error('Token refresh error:', data);
    throw new Error(data.error_description || data.error);
  }

  if (!data.access_token) {
    console.error('No access token in response:', data);
    throw new Error('No access token received');
  }

  return {
    accessToken: data.access_token,
    newRefreshToken: data.refresh_token,
    scope: data.scope
  };
}

// Build XOAUTH2 token for IMAP
function buildXOAuth2Token(email, accessToken) {
  const authString = `user=${email}\x01auth=Bearer ${accessToken}\x01\x01`;
  return Buffer.from(authString).toString('base64');
}

// Fetch emails using IMAP with OAuth2
function fetchEmailsImap(email, accessToken, folder = 'INBOX', limit = 20) {
  return new Promise((resolve, reject) => {
    const xoauth2Token = buildXOAuth2Token(email, accessToken);

    const imap = new Imap({
      user: email,
      xoauth2: xoauth2Token,
      host: 'outlook.office365.com',
      port: 993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      authTimeout: 30000,
      connTimeout: 30000
    });

    const emails = [];
    let hasError = false;

    imap.once('ready', () => {
      imap.openBox(folder, true, (err, box) => {
        if (err) {
          imap.end();
          return reject(new Error(`Cannot open folder: ${err.message}`));
        }

        const totalMessages = box.messages.total;
        console.log(`[${email}] Total messages in ${folder}: ${totalMessages}`);

        if (totalMessages === 0) {
          imap.end();
          return resolve([]);
        }

        // Use UID search to get the most recent emails
        imap.search(['ALL'], (searchErr, uids) => {
          if (searchErr) {
            imap.end();
            return reject(new Error(`Search error: ${searchErr.message}`));
          }

          if (!uids || uids.length === 0) {
            imap.end();
            return resolve([]);
          }

          // Get the last N UIDs (most recent)
          const recentUids = uids.slice(-limit);
          console.log(`[${email}] Fetching ${recentUids.length} emails (UIDs: ${recentUids.slice(-5).join(', ')}...)`);

          const fetchStream = imap.fetch(recentUids, {
            bodies: ['HEADER.FIELDS (FROM TO SUBJECT DATE)'],
            struct: true
          });

          fetchStream.on('message', (msg, seqno) => {
            const emailData = { seqno };

            msg.on('body', (stream, info) => {
              let buffer = '';
              stream.on('data', chunk => buffer += chunk.toString('utf8'));
              stream.once('end', () => {
                const lines = buffer.split('\r\n');
                lines.forEach(line => {
                  const lowerLine = line.toLowerCase();
                  if (lowerLine.startsWith('from:')) {
                    emailData.from = line.substring(5).trim();
                  } else if (lowerLine.startsWith('to:')) {
                    emailData.to = line.substring(3).trim();
                  } else if (lowerLine.startsWith('subject:')) {
                    emailData.subject = line.substring(8).trim();
                  } else if (lowerLine.startsWith('date:')) {
                    emailData.date = line.substring(5).trim();
                  }
                });
              });
            });

            msg.once('attributes', attrs => {
              emailData.uid = attrs.uid;
              emailData.id = attrs.uid; // Use UID as ID
              emailData.flags = attrs.flags;
              emailData.isRead = attrs.flags.includes('\\Seen');
            });

            msg.once('end', () => {
              emails.push(emailData);
            });
          });

          fetchStream.once('error', err => {
            hasError = true;
            imap.end();
            reject(new Error(`Fetch error: ${err.message}`));
          });

          fetchStream.once('end', () => {
            if (!hasError) {
              imap.end();
              // Sort by UID descending (newest first)
              emails.sort((a, b) => b.uid - a.uid);
              console.log(`[${email}] Fetched ${emails.length} emails`);
              resolve(emails);
            }
          });
        });
      });
    });

    imap.once('error', err => {
      reject(new Error(`IMAP error: ${err.message}`));
    });

    imap.once('end', () => {
      // Connection ended
    });

    imap.connect();
  });
}

// Fetch single email content by UID
function fetchEmailContent(email, accessToken, uid, folder = 'INBOX') {
  return new Promise((resolve, reject) => {
    const xoauth2Token = buildXOAuth2Token(email, accessToken);

    const imap = new Imap({
      user: email,
      xoauth2: xoauth2Token,
      host: 'outlook.office365.com',
      port: 993,
      tls: true,
      tlsOptions: { rejectUnauthorized: false },
      authTimeout: 30000,
      connTimeout: 30000
    });

    imap.once('ready', () => {
      imap.openBox(folder, true, (err, box) => {
        if (err) {
          imap.end();
          return reject(new Error(`Cannot open folder: ${err.message}`));
        }

        console.log(`[${email}] Fetching email content for UID: ${uid}`);

        // Fetch the entire email including all parts
        const fetchStream = imap.fetch(uid, {
          bodies: '',
          struct: true
        });

        let emailData = { id: uid, uid };
        let rawEmail = '';

        fetchStream.on('message', (msg) => {
          msg.on('body', (stream) => {
            stream.on('data', chunk => rawEmail += chunk.toString('utf8'));
          });

          msg.once('attributes', attrs => {
            emailData.uid = attrs.uid;
            emailData.flags = attrs.flags;
            emailData.isRead = attrs.flags.includes('\\Seen');
          });
        });

        fetchStream.once('error', err => {
          imap.end();
          reject(new Error(`Fetch error: ${err.message}`));
        });

        fetchStream.once('end', () => {
          imap.end();

          // Parse the raw email
          const parsed = parseRawEmail(rawEmail);
          emailData.from = parsed.from;
          emailData.to = parsed.to;
          emailData.subject = parsed.subject;
          emailData.date = parsed.date;
          emailData.bodyText = parsed.bodyText;
          emailData.bodyHtml = parsed.bodyHtml;

          resolve(emailData);
        });
      });
    });

    imap.once('error', err => {
      reject(new Error(`IMAP error: ${err.message}`));
    });

    imap.connect();
  });
}

// Parse raw email content
function parseRawEmail(rawEmail) {
  const result = {
    from: '',
    to: '',
    subject: '',
    date: '',
    bodyText: '',
    bodyHtml: ''
  };

  // Split headers and body
  const headerEndIndex = rawEmail.indexOf('\r\n\r\n');
  if (headerEndIndex === -1) {
    result.bodyText = rawEmail;
    return result;
  }

  const headerSection = rawEmail.substring(0, headerEndIndex);
  const bodySection = rawEmail.substring(headerEndIndex + 4);

  // Parse headers (handle folded headers)
  const headerLines = headerSection.split(/\r\n(?!\s)/);
  let contentType = '';
  let contentTransferEncoding = '';

  headerLines.forEach(line => {
    const unfoldedLine = line.replace(/\r\n\s+/g, ' ');
    const colonIndex = unfoldedLine.indexOf(':');
    if (colonIndex > 0) {
      const name = unfoldedLine.substring(0, colonIndex).toLowerCase().trim();
      const value = unfoldedLine.substring(colonIndex + 1).trim();

      switch (name) {
        case 'from':
          result.from = decodeHeaderValue(value);
          break;
        case 'to':
          result.to = decodeHeaderValue(value);
          break;
        case 'subject':
          result.subject = decodeHeaderValue(value);
          break;
        case 'date':
          result.date = value;
          break;
        case 'content-type':
          contentType = value;
          break;
        case 'content-transfer-encoding':
          contentTransferEncoding = value.toLowerCase();
          break;
      }
    }
  });

  // Parse body based on content type
  const boundaryMatch = contentType.match(/boundary=["']?([^"';\s]+)["']?/i);

  if (boundaryMatch) {
    // Multipart email
    const boundary = boundaryMatch[1];
    parseMultipart(bodySection, boundary, result);
  } else {
    // Single part email
    let decodedBody = decodeBody(bodySection, contentTransferEncoding);

    if (contentType.toLowerCase().includes('text/html')) {
      result.bodyHtml = decodedBody;
    } else {
      result.bodyText = decodedBody;
    }
  }

  return result;
}

// Parse multipart email body
function parseMultipart(body, boundary, result) {
  const parts = body.split('--' + boundary);

  for (const part of parts) {
    if (part.trim() === '' || part.trim() === '--' || part.startsWith('--')) continue;

    const partHeaderEnd = part.indexOf('\r\n\r\n');
    if (partHeaderEnd === -1) continue;

    const partHeaders = part.substring(0, partHeaderEnd);
    const partBody = part.substring(partHeaderEnd + 4);

    // Parse part headers
    let partContentType = '';
    let partEncoding = '';

    const partHeaderLines = partHeaders.split(/\r\n(?!\s)/);
    partHeaderLines.forEach(line => {
      const unfoldedLine = line.replace(/\r\n\s+/g, ' ');
      const colonIndex = unfoldedLine.indexOf(':');
      if (colonIndex > 0) {
        const name = unfoldedLine.substring(0, colonIndex).toLowerCase().trim();
        const value = unfoldedLine.substring(colonIndex + 1).trim();

        if (name === 'content-type') {
          partContentType = value.toLowerCase();
        } else if (name === 'content-transfer-encoding') {
          partEncoding = value.toLowerCase();
        }
      }
    });

    // Check for nested multipart
    const nestedBoundaryMatch = partContentType.match(/boundary=["']?([^"';\s]+)["']?/i);
    if (nestedBoundaryMatch) {
      parseMultipart(partBody, nestedBoundaryMatch[1], result);
      continue;
    }

    // Decode part body
    const cleanPartBody = partBody.replace(/--$/, '').trim();
    const decodedPart = decodeBody(cleanPartBody, partEncoding);

    if (partContentType.includes('text/html') && !result.bodyHtml) {
      result.bodyHtml = decodedPart;
    } else if (partContentType.includes('text/plain') && !result.bodyText) {
      result.bodyText = decodedPart;
    }
  }
}

// Decode header value (handle =?UTF-8?Q?...?= and =?UTF-8?B?...?= encoding)
function decodeHeaderValue(value) {
  return value.replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (match, charset, encoding, encoded) => {
    try {
      if (encoding.toUpperCase() === 'B') {
        return Buffer.from(encoded, 'base64').toString('utf8');
      } else if (encoding.toUpperCase() === 'Q') {
        const decoded = encoded
          .replace(/_/g, ' ')
          .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
        return decoded;
      }
    } catch (e) {
      return match;
    }
    return match;
  });
}

// Decode body based on transfer encoding
function decodeBody(body, encoding) {
  let decoded = body;

  if (encoding === 'base64') {
    try {
      const cleaned = body.replace(/\s/g, '');
      decoded = Buffer.from(cleaned, 'base64').toString('utf8');
    } catch (e) {
      // Keep original if decode fails
    }
  } else if (encoding === 'quoted-printable') {
    decoded = body
      .replace(/=\r?\n/g, '')
      .replace(/=([0-9A-Fa-f]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  }

  return decoded.trim();
}

// API Routes

// Upload credentials file
app.post('/api/upload', (req, res) => {
  try {
    const content = req.body.content || req.body;
    if (!content || typeof content !== 'string') {
      return res.status(400).json({ error: 'No content provided' });
    }

    uploadedCredentials = parseCredentialsFromContent(content);

    res.json({
      success: true,
      count: uploadedCredentials.length,
      message: `Loaded ${uploadedCredentials.length} accounts`
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Clear uploaded credentials
app.post('/api/clear', (req, res) => {
  uploadedCredentials = null;
  res.json({ success: true, message: 'Credentials cleared' });
});

// Get all accounts (without sensitive data)
app.get('/api/accounts', (req, res) => {
  try {
    const credentials = parseCredentials();
    const accounts = credentials.map(({ id, email }) => ({ id, email }));
    res.json(accounts);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Check account status (validate token)
app.get('/api/accounts/:id/status', async (req, res) => {
  try {
    const credentials = parseCredentials();
    const account = credentials.find(c => c.id === parseInt(req.params.id));

    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const tokenResult = await refreshAccessToken(account.refreshToken, account.clientId);
    res.json({
      status: 'valid',
      email: account.email,
      grantedScope: tokenResult.scope
    });
  } catch (error) {
    res.json({
      status: 'invalid',
      error: error.message
    });
  }
});

// Fetch single email content
app.get('/api/accounts/:id/emails/:emailId', async (req, res) => {
  try {
    const credentials = parseCredentials();
    const account = credentials.find(c => c.id === parseInt(req.params.id));

    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const emailId = parseInt(req.params.emailId);
    const folder = req.query.folder || 'INBOX';

    console.log(`Fetching email ${emailId} for ${account.email}`);

    const tokenResult = await refreshAccessToken(account.refreshToken, account.clientId);
    const emailContent = await fetchEmailContent(account.email, tokenResult.accessToken, emailId, folder);

    res.json(emailContent);
  } catch (error) {
    console.error('Error fetching email content:', error);
    res.status(500).json({ error: error.message });
  }
});

// Fetch emails for an account from all folders
app.get('/api/accounts/:id/emails', async (req, res) => {
  try {
    const credentials = parseCredentials();
    const account = credentials.find(c => c.id === parseInt(req.params.id));

    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const limit = Math.min(parseInt(req.query.limit) || 20, 100);
    const folders = ['INBOX', 'Junk'];

    console.log(`Fetching emails for ${account.email} from folders: ${folders.join(', ')}`);

    const tokenResult = await refreshAccessToken(account.refreshToken, account.clientId);
    console.log(`Token refreshed, using IMAP with OAuth2`);

    // Fetch from all folders in parallel
    const folderPromises = folders.map(async (folder) => {
      try {
        const emails = await fetchEmailsImap(account.email, tokenResult.accessToken, folder, limit);
        return emails.map(e => ({ ...e, folder }));
      } catch (err) {
        console.log(`[${account.email}] Could not fetch ${folder}: ${err.message}`);
        return [];
      }
    });

    const results = await Promise.all(folderPromises);
    const allEmails = results.flat();

    // Sort by date (newest first)
    allEmails.sort((a, b) => {
      const dateA = new Date(a.date || 0);
      const dateB = new Date(b.date || 0);
      return dateB - dateA;
    });

    // Limit total results
    const limitedEmails = allEmails.slice(0, limit);

    res.json({
      email: account.email,
      count: limitedEmails.length,
      emails: limitedEmails.map(e => ({
        id: e.id,
        subject: e.subject || '(No Subject)',
        from: e.from || 'Unknown',
        date: e.date,
        isRead: e.isRead,
        folder: e.folder
      }))
    });
  } catch (error) {
    console.error('Error fetching emails:', error);
    res.status(500).json({ error: error.message });
  }
});

// Check all accounts status
app.get('/api/check-all', async (req, res) => {
  try {
    const credentials = parseCredentials();
    const results = [];

    for (const account of credentials) {
      try {
        const tokenResult = await refreshAccessToken(account.refreshToken, account.clientId);
        results.push({
          id: account.id,
          email: account.email,
          status: 'valid',
          scope: tokenResult.scope
        });
      } catch (error) {
        results.push({
          id: account.id,
          email: account.email,
          status: 'invalid',
          error: error.message
        });
      }
    }

    res.json(results);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Debug endpoint
app.get('/api/debug/:id', async (req, res) => {
  try {
    const credentials = parseCredentials();
    const account = credentials.find(c => c.id === parseInt(req.params.id));

    if (!account) {
      return res.status(404).json({ error: 'Account not found' });
    }

    res.json({
      email: account.email,
      hasPassword: !!account.password,
      refreshTokenPrefix: account.refreshToken.substring(0, 20) + '...',
      refreshTokenLength: account.refreshToken.length,
      clientId: account.clientId
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Serve frontend for all non-API routes (SPA fallback)
app.get('*', (req, res) => {
  const indexPath = path.join(__dirname, '..', 'frontend', 'dist', 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.status(404).send('Frontend not built. Run: npm run build');
  }
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  console.log('Using IMAP with OAuth2 (IMAP.AccessAsUser.All scope)');
});
