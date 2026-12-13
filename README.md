# FitCraft TH — เว็บแอพวางแผนลดน้ำหนัก ออกกำลังกาย และคุมอาหารเฉพาะคุณ

รองรับการใช้งานบนมือถือแบบ **PWA (Progressive Web App)** เพิ่มลงหน้าจอโฮมได้เหมือนแอพจริงบนทั้ง iPhone และ Android และพร้อม Deploy บน **GitHub + Vercel** ทันทีโดยไม่ต้อง Build

## วิธีนำขึ้น GitHub และ Deploy บน Vercel (ใช้เวลา 2 นาที)

### 1. อัปโหลดโค้ดขึ้น GitHub
1. เข้า [github.com](https://github.com) → กด **New repository** ตั้งชื่อ เช่น `fitcraft-th` → กด **Create repository**
2. กดลิงก์ **uploading an existing file**
3. ลากไฟล์ทั้งหมดในโฟลเดอร์นี้ (`index.html`, `styles.css`, `data.js`, `app.js`, `manifest.json`, `sw.js`, `vercel.json`, `icon.svg`, `icon-192.png`, `icon-512.png`, `README.md`) วางลงไป → กด **Commit changes**

### 2. Deploy บน Vercel
1. เข้า [vercel.com](https://vercel.com) → ล็อกอินด้วยบัญชี GitHub
2. กด **Add New... → Project** → เลือก Repository `fitcraft-th`
3. ไม่ต้องตั้งค่า Build Command (เป็น Static HTML/CSS/JS) → กด **Deploy**
4. รอประมาณ 15 วินาที จะได้ลิงก์ `https://fitcraft-th.vercel.app` สำหรับเปิดบนมือถือทันที!

### 3. ติดตั้งเป็นแอพบนหน้าจอมือถือ (PWA)
- **iPhone (Safari):** เปิดลิงก์ Vercel → กดปุ่ม **แชร์ (Share)** ด้านล่าง → เลือก **เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)**
- **Android (Chrome):** เปิดลิงก์ Vercel → กดปุ่ม **📱 ติดตั้งเป็นแอพ** ในหน้าเว็บ หรือกดเมนู `⋮` → **ติดตั้งแอพ / เพิ่มลงหน้าจอหลัก**
