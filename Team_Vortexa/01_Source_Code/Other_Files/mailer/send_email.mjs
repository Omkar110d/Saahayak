import nodemailer from "nodemailer";

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf-8");
}

async function main() {
  const raw = await readStdin();
  const input = JSON.parse(raw || "{}");
  const to = String(input.to || "").trim();
  const subject = String(input.subject || "Saahayak Grievance Notification");
  const text = String(input.text || "");
  const html = input.html ? String(input.html) : undefined;

  const smtpHost = (process.env.SMTP_HOST || "").trim();
  const smtpPort = Number(process.env.SMTP_PORT || 587);
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const smtpFrom =
    (process.env.SMTP_FROM || "").trim() ||
    smtpUser ||
    "saahayak-noreply@example.invalid";

  const isMockAddress = !to || to.endsWith(".invalid");
  const canSendRealSmtp = Boolean(smtpHost && smtpUser && smtpPass && !isMockAddress);

  if (canSendRealSmtp) {
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpPort === 465,
      family: 4,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });
    const info = await transporter.sendMail({
      from: smtpFrom,
      to,
      subject,
      text,
      html,
    });
    console.log(
      JSON.stringify({
        ok: true,
        provider: "nodemailer",
        transport: "smtp",
        simulated: false,
        messageId: info.messageId,
        accepted: info.accepted,
        envelope: info.envelope,
      })
    );
    return;
  }

  // Simulated / offline Nodemailer jsonTransport for mock .invalid contacts or unconfigured SMTP
  const simTransporter = nodemailer.createTransport({
    jsonTransport: true,
  });
  const info = await simTransporter.sendMail({
    from: smtpFrom,
    to: to || "demo-grievance@example.invalid",
    subject,
    text,
    html,
  });
  console.log(
    JSON.stringify({
      ok: true,
      provider: "nodemailer",
      transport: "jsonTransport",
      simulated: true,
      messageId: info.messageId,
      envelope: info.envelope,
    })
  );
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      ok: false,
      provider: "nodemailer",
      error: err?.message || String(err),
    })
  );
  process.exit(1);
});
