# Chloe's Blog

Blog + admin dashboard. Node.js, Express and SQLite.

## Run it on your computer
1. Install Node.js 18 or newer from https://nodejs.org
2. Open a terminal in this folder and run:
   npm install
   npm start
3. Open http://localhost:3000        (the blog)
   Open http://localhost:3000/admin.html   (the admin)

## First time
The first person to register on /admin.html becomes the admin. After that,
registration is closed. To allow it again, start with ALLOW_REGISTER=1.

## Put it online
Use a Node host such as Render or Railway.
- Build command: npm install
- Start command: npm start
- Add a persistent disk and mount it at the "data" folder, or your database
  and articles will be erased on each deploy.
- Then connect your domain in the host's settings.
- Use HTTPS (hosts give it free) so passwords are encrypted.

## Files
server.js          API + database
public/index.html  the blog
public/admin.html  the admin dashboard
data/              created automatically (database)
