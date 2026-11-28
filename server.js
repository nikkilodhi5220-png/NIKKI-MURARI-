import 'dotenv/config';
import express from 'express';
import nodemailer from 'nodemailer';
import cors from 'cors';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
const SITE_PASSWORD = String(process.env.SITE_PASSWORD || '').trim();

let stopRequested = false;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const randomInt = (min, max) =>
  Math.floor(Math.random() * (max - min + 1)) + min;

const generateUniqueRef = () =>
  crypto.randomBytes(3).toString('hex').toUpperCase();

app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ limit: '2mb', extended: true }));

const publicDir = path.join(__dirname, 'public');
if (fs.existsSync(publicDir)) {
  app.use(express.static(publicDir));
}

function createGmailTransporter(email, appPassword) {
  const cleanEmail = String(email || '').toLowerCase().trim();
  const cleanPass = String(appPassword || '').replace(/\s+/g, '').trim();
  const senderDomain = cleanEmail.includes('@')
    ? cleanEmail.split('@')[1]
    : 'gmail.com';

  return nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    name: senderDomain,
    auth: {
      user: cleanEmail,
      pass: cleanPass,
    },
    pool: false,
    socketTimeout: 25000,
    connectionTimeout: 25000,
    tls: {
      rejectUnauthorized: true,
      minVersion: 'TLSv1.2',
    },
  });
}

function isValidEmailAddress(email) {
  return /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(
    String(email || '').trim()
  );
}

function parseRecipientData(input) {
  let email = '';
  let rawName = '';

  if (typeof input === 'object' && input !== null) {
    email = String(input.email || input.recipient || '').trim();
    rawName = String(
      input.name || input.fullName || input.first_name || ''
    ).trim();
  } else if (typeof input === 'string') {
    const str = input.trim();
    const angleMatch = str.match(/^(?:"?([^"]*)"?\s)?<([^>]+)>$/);
    if (angleMatch) {
      rawName = angleMatch[1] ? angleMatch[1].trim() : '';
      email = angleMatch[2].trim();
    } else if (str.includes(',')) {
      const parts = str.split(',');
      if (parts[0].includes('@')) {
        email = parts[0].trim();
        rawName = (parts[1] || '').trim();
      } else {
        rawName = (parts[0] || '').trim();
        email = (parts[1] || '').trim();
      }
    } else {
      email = str;
    }
  }

  email = email.toLowerCase().trim();
  if (!isValidEmailAddress(email)) {
    return null;
  }

  if (!rawName && email.includes('@')) {
    const prefix = email.split('@')[0];
    rawName = prefix.replace(/[0-9_.-]+/g, ' ').trim();
  }

  const formattedName = rawName
    ? rawName
        .split(/\s+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
        .join(' ')
    : '';

  const firstName = formattedName ? formattedName.split(' ')[0] : '';
  const domain = email.includes('@') ? email.split('@')[1] : '';

  return {
    email,
    name: formattedName,
    firstName,
    domain,
  };
}

function parseSpintax(text) {
  if (!text) return '';
  let spun = String(text);
  const regex = /\{([^{}]+)\}/;
  let iterations = 0;

  while (regex.test(spun) && iterations < 80) {
    spun = spun.replace(regex, (_, choices) => {
      if (!choices.includes('|')) return choices.trim();
      const options = choices.split('|');
      const pick = options[randomInt(0, options.length - 1)];
      return pick !== undefined ? pick.trim() : '';
    });
    iterations++;
  }

  return spun.replace(/[ \t]{2,}/g, ' ').trim();
}

function personalizeContent(template, recipient, uniqueTag = '') {
  if (!template) return '';
  let content = parseSpintax(template);

  const displayName = recipient.name || recipient.firstName || 'there';
  const displayFirstName = recipient.firstName || displayName;

  content = content
    .replace(/\{Name\}|\{\{name\}\}/gi, displayName)
    .replace(/\{FirstName\}|\{\{first_name\}\}|\{\{firstname\}\}/gi, displayFirstName)
    .replace(/\{First_Name\}/gi, displayFirstName)
    .replace(/\{Email\}|\{\{email\}\}/gi, recipient.email)
    .replace(/\{Domain\}|\{\{domain\}\}/gi, recipient.domain)
    .replace(/\{Ref\}|\{\{ref_code\}\}/gi, uniqueTag);

  return content.trim();
}

function escapeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function buildPlainAndHtml(personalizedBody, isHtml) {
  const cleanText = String(personalizedBody || '').trim();

  if (isHtml) {
    const plainFallback = cleanText
      .replace(/<style[\s\S]*?<\/style>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/p\s*>/gi, '\n\n')
      .replace(/<\/div\s*>/gi, '\n')
      .replace(/<\/li\s*>/gi, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    return {
      text: plainFallback,
      html: `<div dir="ltr" style="font-family: Arial, sans-serif; font-size: 14px; color: #222222; line-height: 1.55;">${cleanText}</div>`,
    };
  }

  const paragraphs = cleanText
    .split(/\n{2,}/)
    .map(
      (block) =>
        `<p style="margin:0 0 12px 0;">${escapeHtml(block).replace(/\n/g, '<br>')}</p>`
    )
    .join('');

  return {
    text: cleanText,
    html: `<div dir="ltr" style="font-family: Arial, sans-serif; font-size: 14px; color: #222222; line-height: 1.55;">${paragraphs}</div>`,
  };
}

function safeSseWrite(res, payload) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(payload);
  } catch {
    // Ignore write errors on closed connection
  }
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/api/auth', (req, res) => {
  if (!SITE_PASSWORD) {
    return res
      .status(500)
      .json({ success: false, message: 'SITE_PASSWORD is not configured on server' });
  }

  const { password } = req.body || {};
  if (typeof password === 'string' && password === SITE_PASSWORD) {
    return res.json({ success: true, message: 'Authorized' });
  }

  return res.status(401).json({ success: false, message: 'Unauthorized Password' });
});

app.post('/api/verify', async (req, res) => {
  const { email, appPassword } = req.body || {};

  if (!email || !appPassword) {
    return res.status(400).json({ success: false, message: 'Credentials required' });
  }

  const cleanPass = String(appPassword).replace(/\s+/g, '').trim();
  if (cleanPass.length !== 16) {
    return res
      .status(400)
      .json({ success: false, message: 'App Password must be 16 characters' });
  }

  const transporter = createGmailTransporter(email, appPassword);
  try {
    await transporter.verify();
    return res.json({ success: true, message: 'SMTP ready' });
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: err?.message || 'SMTP Auth Failed. Check 16-char App Password.',
    });
  } finally {
    try {
      transporter.close();
    } catch {
      // Ignore
    }
  }
});

app.post('/api/send-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');

  let clientDisconnected = false;
  req.on('close', () => {
    clientDisconnected = true;
  });

  const { email, appPassword, senderName, subject, messageBody, isHtml: isHtmlFlag, recipients } =
    req.body || {};

  if (!email || !appPassword || !Array.isArray(recipients) || recipients.length === 0) {
    safeSseWrite(
      res,
      `data: ${JSON.stringify({ success: false, error: 'Invalid Request Data' })}\n\n`
    );
    safeSseWrite(res, 'data: [DONE]\n\n');
    return res.end();
  }

  const cleanEmail = String(email).toLowerCase().trim();
  const cleanSenderName = String(senderName || '').replace(/["\r\n]/g, '').trim();
  const senderDomain = cleanEmail.includes('@')
    ? cleanEmail.split('@')[1]
    : 'gmail.com';
  stopRequested = false;

  const keepAlivePing = setInterval(() => {
    if (!clientDisconnected) {
      safeSseWrite(res, ': keep-alive\n\n');
    }
  }, 4000);

  const defaultSubject = '{Quick question|Checking in|Quick note}';
  const defaultBody =
    '{Hi|Hello} {FirstName},\n\n{I took a quick look at|I was checking out} {Domain} {and wanted to share a quick note|and had a quick question}.';

  const finalSubjectTemplate =
    subject && String(subject).trim() ? String(subject).trim() : defaultSubject;
  const rawBodyTemplate =
    messageBody && String(messageBody).trim()
      ? String(messageBody)
      : defaultBody;

  const transporter = createGmailTransporter(email, appPassword);

  try {
    for (let i = 0; i < recipients.length; i++) {
      if (stopRequested || clientDisconnected || res.writableEnded) {
        safeSseWrite(
          res,
          `data: ${JSON.stringify({ success: false, error: 'Stopped by User' })}\n\n`
        );
        break;
      }

      const recipient = parseRecipientData(recipients[i]);
      if (!recipient) {
        safeSseWrite(
          res,
          `data: ${JSON.stringify({
            success: false,
            recipient: String(recipients[i] || ''),
            error: 'Invalid email address',
          })}\n\n`
        );
        continue;
      }

      const uniqueTag = generateUniqueRef();

      try {
        const personalizedSubject = personalizeContent(
          finalSubjectTemplate,
          recipient,
          uniqueTag
        );
        const personalizedBody = personalizeContent(
          rawBodyTemplate,
          recipient,
          uniqueTag
        );
        const useHtml = Boolean(isHtmlFlag) || /<[a-z][\s\S]*>/i.test(personalizedBody);
        const { text, html: htmlContent } = buildPlainAndHtml(
          personalizedBody,
          useHtml
        );

        const mailOptions = {
          from: cleanSenderName
            ? `"${cleanSenderName}" <${cleanEmail}>`
            : cleanEmail,
          to: recipient.name
            ? `"${recipient.name}" <${recipient.email}>`
            : recipient.email,
          replyTo: cleanEmail,
          subject: personalizedSubject,
          text,
          html: htmlContent,
          headers: {
            'Message-ID': `<${Date.now()}.${uniqueTag}.${randomInt(1000, 9999)}@${senderDomain}>`,
          },
        };

        await transporter.sendMail(mailOptions);

        safeSseWrite(
          res,
          `data: ${JSON.stringify({
            success: true,
            recipient: recipient.email,
            name: recipient.name,
            ref: uniqueTag,
          })}\n\n`
        );
      } catch (err) {
        safeSseWrite(
          res,
          `data: ${JSON.stringify({
            success: false,
            recipient: recipient.email,
            error: err?.message || 'SMTP send failed',
          })}\n\n`
        );
      }

      if (i + 1 < recipients.length && !stopRequested && !clientDisconnected) {
        await delay(randomInt(250, 550));
      }
    }
  } finally {
    clearInterval(keepAlivePing);
    try {
      transporter.close();
    } catch {
      // Ignore
    }
    safeSseWrite(res, 'data: [DONE]\n\n');
    if (!res.writableEnded) {
      res.end();
    }
  }
});

app.post('/api/stop', (_req, res) => {
  stopRequested = true;
  res.json({ success: true, message: 'Stopped by User' });
});

app.use((_req, res) => {
  const filePath = path.join(publicDir, 'index.html');
  if (fs.existsSync(filePath)) {
    return res.sendFile(filePath);
  }
  return res.status(200).send('OK');
});

app.use((err, _req, res, _next) => {
  console.error('Unhandled server error:', err);
  if (!res.headersSent) {
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
});

if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Mailer server running on port ${PORT}`);
  });
}

export default app;
