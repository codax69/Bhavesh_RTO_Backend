export const MSG_HEADER =
  '🏢 *BHAVESH SOLANKI*\n' +
  '   *RTO & Insurance Advisor*\n' +
  '   📍 Trusted. Reliable. Fast.\n' +
  '━━━━━━━━━━━━━━━━━━━━━━\n\n';

export const CATEGORY_TEMPLATES: Record<string, string> = {
  insurance:
    '🚗 *Vehicle Insurance Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'We would like to inform you that your *Vehicle Insurance Policy* is due to expire on *{end_date}*.\n\n' +
    '⚠️ Driving without valid insurance is illegal and puts you at financial risk. ' +
    'Please renew it before the due date to stay protected and legally compliant.\n\n' +
    '📞 Contact us today to renew your policy quickly and hassle-free.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  permit:
    '📋 *Vehicle Permit Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Permit* is expiring on *{end_date}*.\n\n' +
    '⚠️ Operating a commercial vehicle without a valid permit can result in heavy fines ' +
    'and legal penalties. Please ensure timely renewal to avoid any disruption to your business.\n\n' +
    '📞 Reach out to us and we will handle the renewal process for you smoothly.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  fitness:
    '🔧 *Vehicle Fitness Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Fitness Certificate* is due to expire on *{end_date}*.\n\n' +
    '⚠️ A valid fitness certificate is mandatory for your vehicle to operate legally on the road. ' +
    'Please renew it on time to avoid fines and vehicle detention.\n\n' +
    '📞 Contact us to schedule your fitness renewal without any stress.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  puc:
    '🌿 *PUC Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Pollution Under Control (PUC) Certificate* is expiring on *{end_date}*.\n\n' +
    '⚠️ A valid PUC certificate is legally required for every vehicle. ' +
    'Driving without it can attract on-the-spot fines. Please renew it promptly.\n\n' +
    '📞 We can assist you with a quick and easy PUC renewal. Get in touch today!\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  fitness_puc:
    '🔧 *Fitness & PUC Certificate Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Vehicle Fitness & PUC Certificate* is due to expire on *{end_date}*.\n\n' +
    '⚠️ Both fitness and PUC certifications are mandatory for your vehicle to remain road-legal. ' +
    'Timely renewal ensures you avoid fines and legal complications.\n\n' +
    '📞 Contact us today — we will handle both renewals together for your convenience.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  tax:
    '💰 *Road Tax Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Road Tax* is due for renewal by *{end_date}*.\n\n' +
    '⚠️ Non-payment of road tax can lead to penalties and your vehicle registration may be suspended. ' +
    'Please ensure timely payment to keep your vehicle documents valid.\n\n' +
    '📞 We are here to assist you with the tax renewal process. Contact us now!\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
  license:
    '🪪 *Driving License Renewal Reminder*\n\n' +
    'Dear *{name}*,\n\n' +
    'Your *Driving License* is expiring on *{end_date}*.\n\n' +
    '⚠️ Driving with an expired license is a traffic offence and may lead to fines or legal action. ' +
    'Please renew your license well before the expiry date.\n\n' +
    '📞 Contact us and we will guide you through the renewal process quickly and easily.\n\n' +
    '_Thank you for trusting us with your needs._ 🙏',
};

export function buildMessage(customer: {
  category: string;
  name: string;
  endDate: Date | string | null;
}): string {
  const template = CATEGORY_TEMPLATES[customer.category] || CATEGORY_TEMPLATES.insurance;
  const endDate = customer.endDate ? new Date(customer.endDate) : null;
  const endDateStr = endDate
    ? endDate.toLocaleDateString('en-GB', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      })
    : 'N/A';

  return (
    MSG_HEADER +
    template.replace('{name}', () => customer.name).replace('{end_date}', () => endDateStr)
  );
}
