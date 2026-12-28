
const nodemailer = require('nodemailer');

const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST || 'smtp-relay.brevo.com',
    port: Number(process.env.SMTP_PORT || 587),
    secure: process.env.SMTP_SECURE === 'true',
    requireTLS: true,

    auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
    },

    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000
});

// Verify SMTP connection
async function verifySmtp() {
    try {
        await transporter.verify();
        console.log('SMTP connection established successfully.');
        return true;
    } catch (error) {
        console.error('SMTP connection failed:', error.message);
        return false;
    }
}

// Send email
async function sendEmail({ to, subject, html, text }) {
    if (!process.env.SMTP_USER || !process.env.SMTP_PASS) {
        throw new Error('SMTP credentials are not configured.');
    }

    if (!to || !subject || (!html && !text)) {
        throw new Error('Recipient, subject and email content are required.');
    }

    try {
        const info = await transporter.sendMail({
            from: process.env.EMAIL_FROM,
            to,
            subject,
            text,
            html
        });

        console.log('Email sent successfully:', info.messageId);

        return {
            success: true,
            messageId: info.messageId
        };
    } catch (error) {
        console.error('Email delivery failed:', error.message);
        throw error;
    }
}

module.exports = {
    sendEmail,
    verifySmtp
};
