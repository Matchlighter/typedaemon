# License

TypeDaemon is licensed under the [GNU AGPLv3](https://github.com/Matchlighter/typedaemon/blob/master/LICENSE.md) with an [Application Exception](https://github.com/Matchlighter/typedaemon/blob/master/LICENSE-EXCEPTION.md), an additional permission under section 7 of the AGPL. The license texts are the authority. This page is a plain-language summary, not legal advice.

## Do my apps need to be AGPL?

No. Apps and config files that use TypeDaemon only through its public API can be licensed under any terms you like, including proprietary ones. The public API covers `@td` imports, the app and config loading mechanism, and the HTTP, MQTT and Home Assistant interfaces. Running your app on TypeDaemon, or having TypeDaemon transpile it, doesn't change its license.

The exception stops applying if your app copies TypeDaemon's own code into itself beyond what the public API needs.

## What if I modify TypeDaemon itself?

Modified versions of TypeDaemon stay under the AGPLv3. If you let other people use your modified version over a network, including as a hosted service, you have to offer them the modified source. The same goes for anything that contains or derives from TypeDaemon code beyond the public API, and for changes to the `@resumable` transformer and runtime.

If you convey a modified version, you may drop the Application Exception from your copy. Apps that run on unmodified TypeDaemon keep it.

## Can I use it commercially?

Yes. The AGPLv3 doesn't restrict commercial use. You can run TypeDaemon in a business, and you can sell or keep private the apps you write for it. The AGPL obligations only come into play when you modify or redistribute TypeDaemon.

## Why AGPL?

Mostly because of `@resumable`. I think it's neat technology and I want improvements to it to come back to the project instead of disappearing into closed forks. The Application Exception exists so that this doesn't get in the way of people who just want to write automations.
