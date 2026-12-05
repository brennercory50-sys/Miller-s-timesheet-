import {defineConfig} from '@playwright/test';
export default defineConfig({testDir:'./e2e',workers:1,timeout:180000,use:{baseURL:'http://localhost:3000',browserName:'chromium',headless:true},webServer:{command:'npm start',url:'http://localhost:3000/health',timeout:120000,reuseExistingServer:false,env:{APP_MODE:'staging',PUBLIC_ORIGIN:'http://localhost:3000',PORT:'3000'}}});
