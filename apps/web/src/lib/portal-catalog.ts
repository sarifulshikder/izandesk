type PortalEntry = { en: string; bn: string };

/**
 * Customer portal copy. Kept as a compact key|English|বাংলা catalog so every
 * visible label has a reviewed translation instead of silently falling back to
 * the key name. Web RSS translations are intentionally not route-based: the
 * language is a customer preference stored by AuthContext.
 */
const ROWS = `
portal.alert.acs.body|Your router cannot be reached from the portal right now. Wi-Fi changes may be delayed.|এই মুহূর্তে পোর্টাল থেকে আপনার রাউটারে পৌঁছানো যাচ্ছে না। ওয়াই-ফাই পরিবর্তন বিলম্বিত হতে পারে।
portal.alert.acs.title|Router connection|রাউটার সংযোগ
portal.alert.due.body|You have {amount} due. Pay now to keep your service uninterrupted.|আপনার {amount} বাকি আছে। পরিষেবা নিরবচ্ছিন্ন রাখতে এখন পরিশোধ করুন।
portal.alert.due.title|Payment due|পেমেন্ট বাকি
portal.alert.fup.body|You have used {percent}% of your monthly data allowance.|আপনি মাসিক ডেটা সীমার {percent}% ব্যবহার করেছেন।
portal.alert.fup.title|Usage alert|ব্যবহার সতর্কতা
portal.alert.kyc.body|A document needs review or replacement. Check Documents for details.|একটি নথি পর্যালোচনা বা প্রতিস্থাপন প্রয়োজন। বিশদে নথি দেখুন।
portal.alert.kyc.title|Document action needed|নথির প্রয়োজনীয় পদক্ষেপ
portal.alert.payment.body|We are verifying payment {ref}. This page updates automatically.|{ref} পেমেন্ট যাচাই করা হচ্ছে। এই পৃষ্ঠা স্বয়ংক্রিয়ভাবে আপডেট হবে।
portal.alert.payment.title|Payment submitted|পেমেন্ট জমা দেওয়া হয়েছে
portal.alert.renewal.title|Service restricted|পরিষেবা সীমাবদ্ধ
portal.alert.soon.title|Expiry approaching|মেয়াদ শেষ হতে চলেছে
portal.alerts.title|Things that need your attention|আপনার মনোযোগ প্রয়োজন এমন বিষয়
portal.announcements|Announcements|ঘোষণা
portal.dismiss|Dismiss|বাতিল
portal.documents.file|Choose a file|ফাইল নির্বাচন করুন
portal.documents.hint|Accepted formats: JPG, PNG, PDF or WEBP, up to 5 MB. Your file is encrypted at rest.|গ্রহণযোগ্য ফরম্যাট: JPG, PNG, PDF বা WEBP, সর্বোচ্চ ৫ MB। আপনার ফাইল এনক্রিপ্ট করে সংরক্ষণ করা হয়।
portal.documents.mine|My documents|আমার নথি
portal.documents.none|No documents uploaded yet.|এখনো কোনো নথি আপলোড করা হয়নি।
portal.documents.openFailed|Could not open that document.|এই নথিটি খোলা যায়নি।
portal.documents.replacement|Upload replacement|প্রতিস্থাপন আপলোড করুন
portal.documents.replacementDone|Replacement uploaded for review.|প্রতিস্থাপন পর্যালোচনার জন্য আপলোড করা হয়েছে।
portal.documents.replacementNote|This upload replaces your earlier document for the same ID type.|এই আপলোড একই আইডি ধরণের আগের নথিটি প্রতিস্থাপন করবে।
portal.documents.reviewNote|Review note|পর্যালোচনা মন্তব্য
portal.documents.reviewed|Reviewed|পর্যালোচিত
portal.documents.selectReplacement|Choose a replacement file below.|নিচে প্রতিস্থাপন ফাইল নির্বাচন করুন।
portal.documents.type|Document type|নথির ধরণ
portal.documents.upload|Upload a document|নথি আপলোড করুন
portal.documents.uploadDone|Document uploaded for review.|পর্যালোচনার জন্য নথি আপলোড করা হয়েছে।
portal.documents.uploadFailed|Upload failed.|আপলোড ব্যর্থ হয়েছে।
portal.documents.uploadReplacement|Upload replacement|প্রতিস্থাপন আপলোড করুন
portal.getSupport|Get support|সাপোর্ট নিন
portal.invoices.advance|Pay in advance|অগ্রিম পেমেন্ট
portal.invoices.advanceBody|Add advance balance to your account. It is applied to future invoices automatically.|আপনার অ্যাকাউন্টে অগ্রিম ব্যালেন্স যোগ করুন। তা স্বয়ংক্রিয়ভাবে ভবিষ্যতের ইনভয়েসে প্রয়োগ হবে।
portal.invoices.advanceLabel|Advance {amount}|অগ্রিম {amount}
portal.invoices.amount|Amount|পরিমাণ
portal.invoices.confirmHint|Payment is confirmed by the server. Do not rely on the gateway redirect alone.|পেমেন্ট সার্ভার দ্বারা নিশ্চিত হয়। শুধু গেটওয়ে রিডাইরেক্টের উপর নির্ভর করবেন না।
portal.invoices.currentDue|Current due|বর্তমান বাকি
portal.invoices.due|Due|বাকি
portal.invoices.invalidAmount|Enter an amount greater than zero.|শূন্যের চেয়ে বড় অর্থ লিখুন।
portal.invoices.invoice|Invoice|ইনভয়েস
portal.invoices.list|Invoice history|ইনভয়েস ইতিহাস
portal.invoices.none|No invoices found.|কোনো ইনভয়েস পাওয়া যায়নি।
portal.invoices.payWith|Pay with {gateway}|{gateway} দিয়ে পরিশোধ করুন
portal.invoices.period|Period|সময়কাল
portal.invoices.total|Total|মোট
portal.live.rateUnavailable|Live rate unavailable|লাইভ হার পাওয়া যাচ্ছে না
portal.live.lastReported|last reported (RADIUS)|শেষ রিপোর্ট (RADIUS)
portal.sandbox.eyebrow|IzanDesk · Sandbox payment|IzanDesk · স্যান্ডবক্স পেমেন্ট
portal.sandbox.title|Sandbox checkout|স্যান্ডবক্স চেকআউট
portal.sandbox.warning|Test payment only. No real money is collected.|শুধু পরীক্ষামূলক পেমেন্ট। কোনো বাস্তব অর্থ নেওয়া হয় না।
portal.sandbox.amount|Amount|অর্থ
portal.sandbox.gateway|Gateway|গেটওয়ে
portal.sandbox.reference|Payment reference|পেমেন্ট রেফারেন্স
portal.sandbox.success|Payment verified and your account has been updated. Returning to the portal…|পেমেন্ট যাচাই হয়েছে এবং আপনার অ্যাকাউন্ট আপডেট হয়েছে। পোর্টালে ফিরে যাচ্ছি…
portal.sandbox.return|Return to portal|পোর্টালে ফিরুন
portal.sandbox.confirm|Confirm sandbox payment|স্যান্ডবক্স পেমেন্ট নিশ্চিত করুন
portal.sandbox.verifying|Verifying…|যাচাই করা হচ্ছে…
portal.sandbox.incomplete|This checkout link is incomplete. Please return to the portal and start a new payment.|এই চেকআউট লিংকটি অসম্পূর্ণ। অনুগ্রহ করে পোর্টালে ফিরে নতুন পেমেন্ট শুরু করুন।
portal.sandbox.back|Back to portal|পোর্টালে ফিরে যান
portal.sandbox.footer|The server verifies the amount and records the payment; this page cannot approve it by itself.|সার্ভার অর্থ যাচাই ও পেমেন্ট রেকর্ড করে; এই পেজ নিজে থেকে অনুমোদন দিতে পারে না।
portal.sandbox.sessionExpired|Your portal session has expired. Please sign in again to confirm this payment.|আপনার পোর্টাল সেশনের মেয়াদ শেষ। এই পেমেন্ট নিশ্চিত করতে আবার সাইন ইন করুন।
portal.sandbox.missingRef|Missing payment reference. Please return to the portal and try again.|পেমেন্ট রেফারেন্স নেই। পোর্টালে ফিরে আবার চেষ্টা করুন।
portal.sandbox.failed|Sandbox confirmation failed|স্যান্ডবক্স নিশ্চিতকরণ ব্যর্থ
portal.profile.autoPayNote|Auto-pay is not enabled: saved methods are references only and cannot charge automatically.|অটো-পে চালু নেই: সংরক্ষিত মেথড শুধু রেফারেন্স, স্বয়ংক্রিয়ভাবে চার্জ করতে পারে না।
portal.enum.low|Low|কম
portal.enum.medium|Medium|মধ্যম
portal.enum.high|High|বেশি
portal.enum.critical|Critical|জরুরি
portal.enum.support|Support|সহায়তা
portal.enum.billing|Billing|বিলিং
portal.enum.network|Network|নেটওয়ার্ক
portal.enum.installation|Installation|ইনস্টলেশন
portal.enum.other|Other|অন্যান্য
portal.enum.paid|Paid|পরিশোধিত
portal.enum.due|Due|বকেয়া
portal.enum.pending|Pending|অপেক্ষমান
portal.enum.completed|Completed|সম্পন্ন
portal.enum.failed|Failed|ব্যর্থ
portal.enum.open|Open|খোলা
portal.enum.closed|Closed|বন্ধ
portal.enum.active|Active|সক্রিয়
portal.enum.expired|Expired|মেয়াদোত্তীর্ণ
portal.enum.suspended|Suspended|স্থগিত
portal.enum.approved|Approved|অনুমোদিত
portal.enum.rejected|Rejected|প্রত্যাখ্যাত
portal.live.open|Live traffic popup|লাইভ ট্রাফিক পপআপ
portal.live.pause|Pause|বিরতি
portal.live.resume|Resume|চালু
portal.live.peak|Peak|সর্বোচ্চ
portal.live.avg|Average|গড়
portal.live.window|Window|সময়সীমা
portal.live.unavailable|Live traffic is unavailable right now|এখন লাইভ ট্রাফিক পাওয়া যাচ্ছে না
portal.loadFailed.title|Could not load your portal|আপনার পোর্টাল লোড করা যায়নি
portal.loadFailed.hint|Your session is still valid. Check your connection and retry.|আপনার সেশন এখনো বৈধ। সংযোগ পরীক্ষা করে আবার চেষ্টা করুন।
portal.payment.stillPendingHint|You can keep this page open or check again later with the same reference.|আপনি এই পেজ খোলা রাখতে পারেন বা একই রেফারেন্স দিয়ে পরে আবার দেখতে পারেন।
portal.menu|Open navigation|নেভিগেশন খুলুন
portal.menu.close|Close navigation|নেভিগেশন বন্ধ করুন
portal.nav|Portal navigation|পোর্টাল নেভিগেশন
portal.noLiveSession|No live session right now|এখন কোনো লাইভ সেশন নেই
portal.notifications.announcements|Announcements|ঘোষণা
portal.notifications.messages|Messages|বার্তা
portal.notifications.noMessages|No messages yet.|এখনো কোনো বার্তা নেই।
portal.notifications.none|No announcements yet.|এখনো কোনো ঘোষণা নেই।
portal.overview.account|Account|অ্যাকাউন্ট
portal.overview.address|Address|ঠিকানা
portal.overview.connection|Connection|সংযোগ
portal.overview.expiry|Expiry|মেয়াদ
portal.overview.last7Days|Last 7 days|গত ৭ দিন
portal.overview.liveRate|Live traffic rate|লাইভ ট্রাফিক হার
portal.overview.liveSession|Live session|লাইভ সেশন
portal.overview.liveTraffic|Live traffic|লাইভ ট্রাফিক
portal.overview.monthlyBill|Monthly bill|মাসিক বিল
portal.overview.noInvoices|No recent invoices.|সাম্প্রতিক কোনো ইনভয়েস নেই।
portal.overview.noUsage|No usage recorded yet.|এখনো কোনো ব্যবহার রেকর্ড হয়নি।
portal.overview.recentInvoices|Recent invoices|সাম্প্রতিক ইনভয়েস
portal.overview.status|Status|স্ট্যাটাস
portal.overview.subscription|Subscription details|সাবস্ক্রিপশনের বিশদ
portal.overview.uptime|Uptime|অপটাইম
portal.overview.usageChart|Daily usage|দৈনিক ব্যবহার
portal.payNow|Pay now|এখন পরিশোধ করুন
portal.payment.account|Account state: {state}, expiry {date}|অ্যাকাউন্ট অবস্থা: {state}, মেয়াদ {date}
portal.payment.callbackFailed|The gateway reported {status}. We will verify the real payment status before changing your account.|গেটওয়ে {status} জানিয়েছে। আপনার অ্যাকাউন্ট পরিবর্তন করার আগে আমরা প্রকৃত পেমেন্ট স্ট্যাটাস যাচাই করব।
portal.payment.checkError|Status check failed: {message}|স্ট্যাটাস চেক ব্যর্থ: {message}
portal.payment.checking|Checking every few seconds. Keep this page open.|কয়েক সেকেন্ড পরপর চেক করা হচ্ছে। এই পৃষ্ঠা খোলা রাখুন।
portal.payment.failed|Payment {status}{trx}. Contact support if you were charged.|পেমেন্ট {status}{trx}। আপনার থেকে টাকা কাটা হলে সাপোর্টে যোগাযোগ করুন।
portal.payment.noReference|The payment response did not include a reference.|পেমেন্ট রেসপন্সে কোনো রেফারেন্স ছিল না।
portal.payment.opened|Opened {label} ({ref}). Complete payment in the new tab.|{label} ({ref}) খোলা হয়েছে। নতুন ট্যাবে পেমেন্ট সম্পন্ন করুন।
portal.payment.pendingState|Payment was recorded, but the account is still {state}. We will finish provisioning automatically.|পেমেন্ট রেকর্ড হয়েছে, কিন্তু অ্যাকাউন্ট এখনো {state}। আমরা স্বয়ংক্রিয়ভাবে সংযোগ সক্রিয় করব।
portal.payment.reference|Reference|রেফারেন্স
portal.payment.restored|Service restored. Your new expiry is {date}.|পরিষেবা পুনরুদ্ধার হয়েছে। নতুন মেয়াদ {date}।
portal.payment.sandbox|Sandbox {label} ({ref}) was opened. No real money was charged.|Sandbox {label} ({ref}) খোলা হয়েছে। প্রকৃত অর্থ কাটা হয়নি।
portal.payment.stillPending|Payment {ref} is still pending. Contact support with this reference.|{ref} পেমেন্ট এখনো পেন্ডিং আছে। এই রেফারেন্স নিয়ে সাপোর্টে যোগাযোগ করুন।
portal.payment.submitted|Payment submitted|পেমেন্ট জমা দেওয়া হয়েছে
portal.payment.update|Payment update|পেমেন্ট আপডেট
portal.payment.verifying|Verifying|যাচাই করা হচ্ছে
portal.payments.history|Payment history|পেমেন্ট ইতিহাস
portal.payments.none|No payments found.|কোনো পেমেন্ট পাওয়া যায়নি।
portal.plan.calendarMonth|1 calendar month|১ ক্যালেন্ডার মাস
portal.plan.dataCap|{cap} GB data cap|{cap} GB ডেটা সীমা
portal.plan.days|{value} days|{value} দিন
portal.plan.fup|FUP speed {speed} Mbps|FUP স্পিড {speed} Mbps
portal.plan.months|{value} months|{value} মাস
portal.plan.unlimited|Unlimited data|অসীমিত ডেটা
portal.plans.body|Current plan: {name} ({speed} Mbps). Choose a package below to buy or renew instantly.|বর্তমান প্ল্যান: {name} ({speed} Mbps)। অবিলম্বে কিনতে বা রিনিউ করতে নিচ থেকে প্যাকেজ বেছে নিন।
portal.plans.buyRenew|Buy or renew a package|প্যাকেজ কিনুন বা রিনিউ করুন
portal.plans.buyThis|Buy now|এখন কিনুন
portal.plans.current|Current package|বর্তমান প্যাকেজ
portal.plans.none|No packages are available right now.|এই মুহূর্তে কোনো প্যাকেজ পাওয়া যায়নি।
portal.plans.packageLabel|Package {name}|প্যাকেজ {name}
portal.plans.renewNow|Renew now|এখন রিনিউ করুন
portal.plans.requestChange|Request change|পরিবর্তনের অনুরোধ
portal.plans.requested|Change request sent for {name}.|{name} এর জন্য পরিবর্তনের অনুরোধ পাঠানো হয়েছে।
portal.profile.address|Address|ঠিকানা
portal.profile.autoPay|Enable auto-pay reminder|অটো-পে রিমাইন্ডার চালু করুন
portal.profile.autoPayHint|Auto-pay stores a preference only. Every payment still requires your confirmation and server verification.|অটো-পে শুধু একটি পছন্দ সংরক্ষণ করে। প্রতিটি পেমেন্টের জন্য আপনার নিশ্চিতকরণ এবং সার্ভার যাচাই প্রয়োজন।
portal.profile.contact|Contact details|যোগাযোগের তথ্য
portal.profile.currentDevice|This device|এই ডিভাইস
portal.profile.currentPassword|Current portal password|বর্তমান পোর্টাল পাসওয়ার্ড
portal.profile.default|Default|ডিফল্ট
portal.profile.email|Email|ইমেইল
portal.profile.gateway|Gateway|গেটওয়ে
portal.profile.label|Label|লেবেল
portal.profile.masked|Masked reference|মাস্ক করা রেফারেন্স
portal.profile.methodSaved|Payment method saved.|পেমেন্ট পদ্ধতি সংরক্ষিত হয়েছে।
portal.profile.newPassword|New portal password|নতুন পোর্টাল পাসওয়ার্ড
portal.profile.nidHint|Your NID or identity number is verified by staff and cannot be edited here.|আপনার NID বা পরিচয় নম্বর কর্মী দ্বারা যাচাই করা হয় এবং এখান থেকে সম্পাদনা করা যাবে না।
portal.profile.noMethods|No saved payment methods.|কোনো সংরক্ষিত পেমেন্ট পদ্ধতি নেই।
portal.profile.noSessions|No active portal sessions.|কোনো সক্রিয় পোর্টাল সেশন নেই।
portal.profile.password|Change password|পাসওয়ার্ড পরিবর্তন
portal.profile.passwordChanged|Password changed. Please sign in again.|পাসওয়ার্ড পরিবর্তিত হয়েছে। অনুগ্রহ করে আবার সাইন ইন করুন।
portal.profile.passwordHint|Use at least 12 characters with upper and lower case letters and a digit. Changing this signs out every device.|কমপক্ষে ১২ অক্ষর, বড় ও ছোট হাতের অক্ষর এবং একটি অঙ্ক ব্যবহার করুন। পরিবর্তন করলে সব ডিভাইস লগ আউট হবে।
portal.profile.phone|Phone|ফোন
portal.profile.preferredGateway|Preferred gateway|পছন্দের গেটওয়ে
portal.profile.prefs|Payment preferences|পেমেন্ট পছন্দ
portal.profile.prefsSaved|Preferences saved.|পছন্দ সংরক্ষিত হয়েছে।
portal.profile.referenceSaved|Reference saved|রেফারেন্স সংরক্ষিত
portal.profile.remove|Remove|অপসারণ
portal.profile.revoke|Revoke|প্রত্যাহার
portal.profile.save|Save profile|প্রোফাইল সংরক্ষণ
portal.profile.saveMethod|Save method|পদ্ধতি সংরক্ষণ
portal.profile.savePrefs|Save preferences|পছন্দ সংরক্ষণ
portal.profile.saved|Profile saved.|প্রোফাইল সংরক্ষিত হয়েছে।
portal.profile.savedMethods|Saved payment methods|সংরক্ষিত পেমেন্ট পদ্ধতি
portal.profile.selectGateway|Select a gateway|একটি গেটওয়ে নির্বাচন করুন
portal.profile.sessionHint|Sign out any device you do not recognise.|আপনি যে ডিভাইস চিনেন না, সেটি লগ আউট করুন।
portal.profile.sessionRevoked|Device signed out.|ডিভাইস লগ আউট করা হয়েছে।
portal.profile.sessions|Active sessions|সক্রিয় সেশন
portal.profile.setDefault|Set as default|ডিফল্ট হিসেবে নির্ধারণ করুন
portal.profile.unknownDevice|Unknown device|অজানা ডিভাইস
portal.profile.updatePassword|Update password|পাসওয়ার্ড আপডেট
portal.quick.payHint|Invoices and advance|ইনভয়েস ও অগ্রিম
portal.quick.renewHint|Buy more validity|আরও মেয়াদ কিনুন
portal.quick.speedHint|Check your line|আপনার লাইন যাচাই করুন
portal.quick.supportHint|Open a ticket|টিকিট খুলুন
portal.quickActions|Quick actions|দ্রুত পদক্ষেপ
portal.sessionExpired|Your session has expired. Please sign in again.|আপনার সেশনের মেয়াদ শেষ হয়েছে। অনুগ্রহ করে আবার সাইন ইন করুন।
portal.speedtest.authError|Speed test requires a valid portal session.|স্পিডটেস্টের জন্য বৈধ পোর্টাল সেশন প্রয়োজন।
portal.speedtest.body|Runs against the IzanDesk server (not your router/NAS), so this is a rough check of your current session — not a guaranteed line rate.|IzanDesk সার্ভারের বিপরীতে চালানো হয় (আপনার রাউটার/NAS নয়), তাই এটি আপনার বর্তমান সেশনের একটি মোটামুটি পরীক্ষা — গ্যারান্টিযুক্ত লাইন স্পিড নয়।
portal.speedtest.download|Download|ডাউনলোড
portal.speedtest.measured|Measured {at}|{at} এ পরিমাপ করা হয়েছে
portal.speedtest.ping|Ping|পিং
portal.speedtest.run|Run speed test|স্পিডটেস্ট চালান
portal.speedtest.testing|Testing…|পরীক্ষা চলছে…
portal.speedtest.title|Internet speed test|ইন্টারনেট স্পিডটেস্ট
portal.speedtest.upload|Upload|আপলোড
portal.stat.connection|Connection|সংযোগ
portal.stat.due|Amount due|বাকি অর্থ
portal.stat.dueHint|Pay online any time|যেকোনো সময় অনলাইনে পরিশোধ করুন
portal.stat.package|Package|প্যাকেজ
portal.stat.sessionHours|{hours} session hours this month|এই মাসে {hours} ঘণ্টা সেশন
portal.stat.sessionHoursWindow|{hours} session hours in the selected usage window|নির্বাচিত ব্যবহার সময়কালে {hours} ঘণ্টা সেশন
portal.stat.usage|Usage|ব্যবহার
portal.status.unknown|Status unknown|স্ট্যাটাস অজানা
portal.tickets.category|Category|বিভাগ
portal.tickets.create|Create a ticket|টিকিট তৈরি করুন
portal.tickets.description|Description|বর্ণনা
portal.tickets.mine|My tickets|আমার টিকিট
portal.tickets.noReplies|No replies yet.|এখনো কোনো উত্তর নেই।
portal.tickets.none|No tickets yet.|এখনো কোনো টিকিট নেই।
portal.tickets.priority|Priority|অগ্রাধিকার
portal.tickets.reply|Write a reply|উত্তর লিখুন
portal.tickets.select|Select a ticket|একটি টিকিট নির্বাচন করুন
portal.tickets.selectBody|Choose a ticket from the list to read replies and send a message to support.|উত্তর পড়তে এবং সাপোর্টে বার্তা পাঠাতে তালিকা থেকে একটি টিকিট বেছে নিন।
portal.tickets.sla|SLA due|SLA ডিউ
portal.tickets.subject|Subject|বিষয়
portal.tickets.submit|Submit ticket|টিকিট জমা দিন
portal.tickets.submitted|Ticket submitted.|টিকিট জমা দেওয়া হয়েছে।
portal.units.kbps|kbps|kbps
portal.units.mbps|Mbps|Mbps
portal.units.minutes|minutes|মিনিট
portal.units.ms|ms|মিলিসেকেন্ড
portal.units.rx|Download|ডাউনলোড
portal.units.sessions|sessions|সেশন
portal.units.tx|Upload|আপলোড
portal.usage.daily|Daily use|দৈনিক ব্যবহার
portal.usage.ended|Ended|শেষ
portal.usage.exempt|Unlimited usage — no fair usage cap applies to this plan.|এই প্ল্যানে ব্যবহার অসীম — কোনো ন্যায্য ব্যবহার সীমা প্রযোজ্য নয়।
portal.usage.fup|Fair usage policy|ন্যায্য ব্যবহার নীতি
portal.usage.fupSpeed|Reduced speed {speed} Mbps after cap|সীমার পর {speed} Mbps গতি কমানো হবে
portal.usage.noDaily|No daily usage yet.|এখনো দৈনিক ব্যবহার নেই।
portal.usage.noSessions|No sessions recorded.|কোনো সেশন রেকর্ড হয়নি।
portal.usage.open|Open|চলমান
portal.usage.overCap|Cap exceeded|সীমা অতিক্রম
portal.usage.period.day|daily|দৈনিক
portal.usage.period.month|monthly|মাসিক
portal.usage.period.rolling30|rolling 30 days|গত ৩০ দিন
portal.usage.period.unknown|current|বর্তমান
portal.usage.period.week|weekly|সাপ্তাহিক
portal.usage.quotaUnavailable|Usage data is temporarily unavailable. Refresh to try again, or contact support if it persists.|ব্যবহারের তথ্য সাময়িকভাবে পাওয়া যাচ্ছে না। রিফ্রেশ করে আবার চেষ্টা করুন; সমস্যা থাকলে সাপোর্টে যোগাযোগ করুন।
portal.usage.remaining|{bytes} remaining in this {period} cycle|এই {period} চক্রে {bytes} বাকি
portal.usage.sessions|Session history|সেশন ইতিহাস
portal.usage.start|Start|শুরু
portal.usage.stop|End|শেষ
portal.usage.throttled|Speed currently reduced|বর্তমানে গতি কমানো হয়েছে
portal.usage.unavailable|Usage data is temporarily unavailable. Try refreshing the page.|ব্যবহারের তথ্য সাময়িকভাবে পাওয়া যাচ্ছে না। পৃষ্ঠা রিফ্রেশ করে আবার চেষ্টা করুন।
portal.usage.usedOf|{used} used of {cap} cap|{cap} এর মধ্যে {used} ব্যবহৃত
portal.usage.withinCap|Within cap|সীমার মধ্যে
portal.validity.countdown|{days} days, {hours} hours left|{days} দিন {hours} ঘণ্টা বাকি
portal.validity.progress|Validity progress|মেয়াদ অগ্রগতি
portal.wifi.apply|Apply Wi-Fi settings|ওয়াই-ফাই সেটিং প্রয়োগ করুন
portal.wifi.body|Change the SSID or password on a router linked to your account.|আপনার অ্যাকাউন্টের সাথে লিংক করা রাউটারের SSID বা পাসওয়ার্ড পরিবর্তন করুন।
portal.wifi.device|Router|রাউটার
portal.wifi.devices|{count} linked router(s)|{count} টি লিংক করা রাউটার
portal.wifi.notConfigured|not configured|কনফিগার করা নেই
portal.wifi.password|New Wi-Fi password|নতুন ওয়াই-ফাই পাসওয়ার্ড
portal.wifi.reachable|reachable|পৌঁছানো যাচ্ছে
portal.wifi.selectDevice|Select a router|একটি রাউটার নির্বাচন করুন
portal.wifi.ssid|Wi-Fi name (SSID)|ওয়াই-ফাই নাম (SSID)
portal.wifi.status|ACS status|ACS স্ট্যাটাস
portal.wifi.submitted|Wi-Fi change submitted. It may take a moment to reach the router.|ওয়াই-ফাই পরিবর্তন জমা দেওয়া হয়েছে। রাউটারে পৌঁছাতে কিছুক্ষণ লাগতে পারে।
portal.wifi.title|Wi-Fi settings|ওয়াই-ফাই সেটিংস
portal.wifi.unreachable|unreachable|পৌঁছানো যাচ্ছে না
portal.nav.service|Service|পরিষেবা
portal.nav.billing|Billing|বিলিং
portal.nav.account|Account|অ্যাকাউন্ট
portal.more|More|আরও
portal.login.kicker|Customer self-care, refined|গ্রাহক স্ব-পরিচর্যা, সুপরিচিত
portal.login.headline|Your connection, in one calm place|আপনার সংযোগ, এক শান্ত জায়গায়
portal.login.lead|Check your plan, pay in seconds, and see service return the moment payment is verified.|আপনার প্ল্যান দেখুন, কয়েক সেকেন্ডে পরিশোধ করুন, এবং পেমেন্ট যাচাই হওয়ার সাথে সাথে পরিষেবা ফিরে পাবেন।
portal.login.point1|Live connection and expiry at a glance|লাইভ সংযোগ ও মেয়াদ এক নজরে
portal.login.point2|Server-verified payments, never a redirect guess|সার্ভার-যাচাইকৃত পেমেন্ট, রিডাইরেক্টের অনুমান নয়
portal.login.point3|Bilingual support in English and বাংলা|ইংরেজি ও বাংলায় দ্বিভাষিক সহায়তা
portal.login.secured|Private portal session · Encrypted identity documents|ব্যক্তিগত পোর্টাল সেশন · এনক্রিপ্টেড পরিচয় নথি
portal.hero.subtitle|Everything about your subscription, made simple.|আপনার সাবস্ক্রিপশনের সব কিছু, সহজ করে।
portal.help.title|Need a hand?|সহায়তা লাগবে?
portal.help.body|Open a support ticket and our team will pick it up from here.|একটি সাপোর্ট টিকিট খুলুন, আমাদের দল এখান থেকেই দেখবে।
portal.service.title|Service snapshot|পরিষেবার সারাংশ
portal.service.line|Speed and live session details stay in sync with billing.|গতি ও লাইভ সেশনের তথ্য বিলিংয়ের সাথে সমন্বিত থাকে।
portal.section.invoices|Review invoices and pay securely from one place.|ইনভয়েস দেখুন এবং এক জায়গায় নিরাপদে পরিশোধ করুন।
portal.section.payments|Every verified payment, with its reference and status.|প্রতিটি যাচাইকৃত পেমেন্ট, তার রেফারেন্স ও স্ট্যাটাসসহ।
portal.section.usage|See how much data you used and where your plan stands.|আপনি কত ডেটা ব্যবহার করেছেন এবং আপনার প্ল্যান কোথায় আছে তা দেখুন।
portal.section.tickets|Support requests and their conversations, all in one thread.|সাপোর্ট অনুরোধ ও তাদের কথোপকথন, একই থ্রেডে।
portal.section.plans|Choose a package and restore your connection in one step.|একটি প্ল্যান বেছে নিন এবং এক ধাপে সংযোগ ফিরিয়ে আনুন।
portal.section.documents|Identity documents reviewed by our verification team.|আমাদের যাচাই দল দ্বারা পর্যালোচিত পরিচয় নথি।
portal.section.notifications|Announcements and account messages from IzanDesk.|IzanDesk থেকে ঘোষণা ও অ্যাকাউন্ট বার্তা।
portal.section.speedtest|Measure your current download, upload and latency.|আপনার বর্তমান ডাউনলোড, আপলোড ও লেটেন্সি পরিমাপ করুন।
portal.section.wifi|Manage your Wi-Fi name and password through your router.|রাউটারের মাধ্যমে আপনার ওয়াই-ফাই নাম ও পাসওয়ার্ড পরিচালনা করুন।
portal.section.profile|Your contact details, preferences, payment methods and sessions.|আপনার যোগাযোগের তথ্য, পছন্দ, পেমেন্ট পদ্ধতি ও সেশন।
portal.loading|Loading your portal…|আপনার পোর্টাল লোড হচ্ছে…
portal.login.forgotPassword|Forgot password?|পাসওয়ার্ড ভুলে গেছেন?
portal.login.showPassword|Show password|পাসওয়ার্ড দেখান
portal.login.hidePassword|Hide password|পাসওয়ার্ড লুকান
portal.overview.advanceCredit|Advance credit|অগ্রিম ক্রেডিট
portal.invoices.advanceBalance|Advance balance: {amount}|অগ্রিম ব্যালেন্স: {amount}
portal.invoices.details|Details|বিশদ
portal.invoices.hideDetails|Hide details|বিশদ লুকান
portal.invoices.items|Line items|ইনভয়েস আইটেম
portal.invoices.noItems|No itemized breakdown available.|কোনো আইটেম বিবরণ পাওয়া যায়নি।
portal.invoices.dueAt|Due date|পরিশোধের শেষ তারিখ
portal.payment.openCheckout|Open payment page|পেমেন্ট পৃষ্ঠা খুলুন
portal.payment.checkStatus|Check status|স্ট্যাটাস পরীক্ষা করুন
portal.payment.gatewayLabel|Payment gateway|পেমেন্ট গেটওয়ে
portal.payments.purpose|Purpose|উদ্দেশ্য
portal.payments.purpose.INVOICE|Invoice|ইনভয়েস
portal.payments.purpose.INVOICE_PAYMENT|Invoice payment|ইনভয়েস পেমেন্ট
portal.payments.purpose.ADVANCE|Advance|অগ্রিম
portal.payments.purpose.ADVANCE_PAYMENT|Advance payment|অগ্রিম পেমেন্ট
portal.payments.purpose.PACKAGE_PURCHASE|Package renewal|প্যাকেজ রিনিউ
portal.plans.noGateway|No online payment gateway is active right now.|এই মুহূর্তে কোনো অনলাইন পেমেন্ট গেটওয়ে সক্রিয় নেই।
portal.plans.terminated|This account is terminated. Please contact support to reactivate.|এই অ্যাকাউন্টটি বন্ধ রয়েছে। পুনরায় সক্রিয় করতে সাপোর্টে যোগাযোগ করুন।
portal.plans.notAvailable|Unavailable|অনুপলব্ধ
portal.documents.number|Document number (optional)|নথি নম্বর (ঐচ্ছিক)
portal.documents.issuer|Issuer / Authority (optional)|প্রদানকারী কর্তৃপক্ষ (ঐচ্ছিক)
portal.documents.expiresAt|Expiry date (optional)|মেয়াদোত্তীর্ণ তারিখ (ঐচ্ছিক)
portal.documents.cancelReplacement|Cancel replacement|প্রতিস্থাপন বাতিল
portal.tickets.repliesCount|{count} replies|{count} টি উত্তর
portal.tickets.assignedTo|Assigned to {name}|দায়িত্বপ্রাপ্ত: {name}
portal.wifi.noDevices|No TR-069 router is linked to your account yet. Contact support if your router supports remote Wi-Fi setup.|আপনার অ্যাকাউন্টের সাথে এখনো কোনো TR-069 রাউটার লিংক করা নেই। রাউটারে দূরবর্তী ওয়াই-ফাই সেটআপ সমর্থিত হলে সাপোর্টে যোগাযোগ করুন।
portal.wifi.lastInform|Last seen {at}|সর্বশেষ সংযুক্ত {at}
portal.speedtest.failed|Speed test could not be completed. Please try again.|স্পিডটেস্ট সম্পন্ন করা যায়নি। অনুগ্রহ করে আবার চেষ্টা করুন।
portal.speedtest.rateLimited|Too many speed tests in a short time. Please wait a minute before trying again.|অল্প সময়ে অনেক বেশি স্পিডটেস্ট চালানো হয়েছে। অনুগ্রহ করে এক মিনিট অপেক্ষা করুন।
portal.profile.confirmPassword|Confirm new password|নতুন পাসওয়ার্ড নিশ্চিত করুন
portal.profile.passwordMismatch|New password and confirmation do not match.|নতুন পাসওয়ার্ড এবং নিশ্চিতকরণ মেলেনি।
portal.profile.revokeOthers|Sign out other devices|অন্যান্য ডিভাইস লগ আউট করুন
portal.profile.othersRevoked|Signed out other devices.|অন্যান্য ডিভাইস লগ আউট করা হয়েছে।
portal.profile.defaultUpdated|Default payment method updated.|ডিফল্ট পেমেন্ট পদ্ধতি আপডেট করা হয়েছে।
portal.captive.titleExpired|Service suspended or expired|পরিষেবা স্থগিত বা মেয়াদোত্তীর্ণ
portal.captive.titleWalledGarden|Internet access is restricted|ইন্টারনেট সংযোগ সীমাবদ্ধ
portal.captive.subtitle|Renew online or verify your account to restore internet access immediately.|তাৎক্ষণিক ইন্টারনেট সংযোগ ফিরে পেতে অনলাইনে রিনিউ করুন বা অ্যাকাউন্ট যাচাই করুন।
portal.captive.walledHint|Your connection has been placed in walled-garden mode (usually due to an unpaid invoice or expired plan). Sign in below to review your balance and restore service.|আপনার সংযোগটি ওয়াল্ড-গার্ডেন মোডে রাখা হয়েছে (সাধারণত বকেয়া ইনভয়েস বা মেয়াদোত্তীর্ণ প্ল্যানের কারণে)। বকেয়া দেখতে এবং সংযোগ ফিরিয়ে আনতে নিচে সাইন ইন করুন।
portal.captive.signInTitle|Sign in to restore access|সংযোগ ফিরিয়ে আনতে সাইন ইন করুন
portal.captive.usernamePlaceholder|Username or Client Code|ইউজারনেম বা ক্লায়েন্ট কোড
portal.captive.passwordPlaceholder|Portal Password|পোর্টাল পাসওয়ার্ড
portal.captive.passwordRequired|Enter your portal password to check this account.|এই অ্যাকাউন্ট দেখতে পোর্টাল পাসওয়ার্ড দিন।
portal.captive.identifierRequired|Enter your username or client code.|আপনার ইউজারনেম বা ক্লায়েন্ট কোড দিন।
portal.captive.checking|Checking…|যাচাই হচ্ছে…
portal.captive.checkBalance|Check Balance & Packages|ব্যালেন্স ও প্যাকেজ দেখুন
portal.captive.accountLabel|Account|অ্যাকাউন্ট
portal.captive.statusLabel|Status|স্ট্যাটাস
portal.captive.currentPlanLabel|Current Plan|বর্তমান প্ল্যান
portal.captive.expiryLabel|Expiry|মেয়াদ
portal.captive.balanceDueLabel|Balance Due|বকেয়া পরিমাণ
portal.captive.advanceCreditLabel|Advance Credit|অগ্রিম ক্রেডিট
portal.captive.signOut|Sign out|সাইন আউট
portal.captive.unpaidTitle|Unpaid Invoices & Dues|বকেয়া ইনভয়েস ও বিল
portal.captive.periodLabel|Period|সময়কাল
portal.captive.dueLabel|Due|বকেয়া
portal.captive.totalLabel|Total|মোট
portal.captive.orPayAdvance|Or add advance credit directly|অথবা সরাসরি অগ্রিম ব্যালেন্স যোগ করুন
portal.captive.advanceAmountPlaceholder|Advance amount|অগ্রিম পরিমাণ
portal.captive.choosePackage|Select a package to activate / renew|সক্রিয় বা রিনিউ করতে একটি প্যাকেজ বেছে নিন
portal.captive.noPackages|No packages available right now.|এই মুহূর্তে কোনো প্যাকেজ পাওয়া যাচ্ছে না।
portal.captive.noGateways|No online payment gateway is active right now. Contact ISP billing support.|এই মুহূর্তে কোনো অনলাইন পেমেন্ট গেটওয়ে সক্রিয় নেই। আইএসপি বিলিং সাপোর্টে যোগাযোগ করুন।
portal.captive.openPortal|Open Full Customer Portal|সম্পূর্ণ গ্রাহক পোর্টাল খুলুন
portal.captive.payDueNow|Open Self-Care Billing|স্ব-পরিচর্যা বিলিং খুলুন
portal.captive.supportHint|Paid offline or need help?|অফলাইনে পরিশোধ করেছেন বা সাহায্য প্রয়োজন?
portal.captive.paymentTitle|Payment Status|পেমেন্টের অবস্থা
portal.captive.verifyRedirect|Waiting for gateway verification…|গেটওয়ে যাচাইয়ের জন্য অপেক্ষা করা হচ্ছে…
portal.captive.activated|Payment verified & service activated! You can now browse normally.|পেমেন্ট যাচাই হয়েছে ও পরিষেবা সক্রিয় হয়েছে! আপনি এখন স্বাভাবিকভাবে ব্রাউজ করতে পারেন।
portal.captive.completedPending|Payment completed ({status}), still activating…|পেমেন্ট সম্পন্ন ({status}), সংযোগ সক্রিয় হচ্ছে…
portal.captive.pendingPrompt|Payment is pending. Click below after finishing payment on the gateway.|পেমেন্ট পেন্ডিং আছে। গেটওয়েতে পরিশোধ শেষে নিচে ক্লিক করুন।
portal.captive.recheck|Re-check Status|পুনরায় যাচাই করুন
portal.captive.openCheckout|Open Payment Window|পেমেন্ট উইন্ডো খুলুন
portal.ledger|Ledger|লেজার
portal.ledger.balance|Ledger Balance|লেজার ব্যালেন্স
portal.ledger.due|Current Due|বর্তমান বকেয়া
portal.ledger.advance|Advance Credit|অগ্রিম জমা
portal.ledger.date|Date|তারিখ
portal.ledger.description|Description|বিবরণ
portal.ledger.debit|Charges|চার্জ
portal.ledger.credit|Payments|পেমেন্ট
portal.ledger.none|No ledger entries yet.|এখনো কোনো লেজার এন্ট্রি নেই।
portal.ledger.invoice|Invoice|ইনভয়েস
portal.ledger.payment|Payment|পেমেন্ট
portal.notices|Notices|নোটিশ
portal.movies|Movies|মুভি
portal.movies.empty|No movie servers are available right now.|এখন কোনো মুভি সার্ভার পাওয়া যাচ্ছে না।
portal.section.ledger|Your running account ledger: every bill and payment with balance.|আপনার অ্যাকাউন্টের লেজার: প্রতিটি বিল ও পেমেন্টসহ ব্যালেন্স।
portal.section.notices|Important notices from your ISP.|আপনার আইএসপি থেকে গুরুত্বপূর্ণ নোটিশ।
portal.section.movies|Movie and streaming servers for subscribers.|সাবস্ক্রাইবারদের জন্য মুভি ও স্ট্রিমিং সার্ভার।
`;

export const PORTAL_CATALOG: Record<string, PortalEntry> = ROWS.trim()
  .split('\n')
  .reduce((catalog, line) => {
    const [key, en, bn] = line.split('|');
    catalog[key] = { en, bn };
    return catalog;
  }, {} as Record<string, PortalEntry>);
