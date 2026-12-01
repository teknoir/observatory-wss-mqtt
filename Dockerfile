FROM node:22-slim

WORKDIR /usr/src/app

COPY . .

RUN npm install

EXPOSE 8080 8081

# Run the application
CMD ["npm", "run", "start"]


