# ps5_stock_tracker
A Project for Tracking PS5 and PS5 Pro Stock on PlayStation Direct (UK). The project will use [Telegram](https://telegram.org/)

## Pre-Requisites
First make sure [npm](https://docs.npmjs.com/downloading-and-installing-node-js-and-npm) is installed 

Then install these npm packages

```bash
npm install playwright
```

then

```bash
npx playwright install chromium
```

and

```bash
npm install dotenv
```

## Telegram Setup
This process will use a bot to send you notifications 

1. Search for **@BotFather**
   ![Image](/images/BotFather.PNG "BotFather")

2. Start creating the bot using the **/start** and **/newbot** commands
   ![Image](/images/start.jpg "Start")

3. You will be asked to create a Username
   ![Image](/images/username.jpg "Username")

4. Then Telegram will return a token to use the HTTP API
   
   ![Image](/images/u_token_1.PNG "Token")
   ![Image](/images/u_token_2.PNG "Token 2")

6. Get the Chat ID
   - Search Telegram for **@userinfobot** or **@getidsbot**, open the chat, and tap Start (or send /start). It replies with your numeric ID.
   - or Message or add your bot to the target chat, then send a test message there, then open https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates in you browser and Look for "chat":{"id": ...} inside result (message.chat.id or channel_post.chat.id).
     ![Image](/images/chat_id.PNG "UserInfoBot")

7. Fill the required values in a **.env** file copied from **.env.example** in the root folder
8. Result
   ![Image](/images/Result.PNG "Result")

## Happy Tracking ❤️
