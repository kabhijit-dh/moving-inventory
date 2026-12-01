# Moving Inventory PWA

A phone-first Progressive Web App (PWA) to track boxes, items, and box photographs while moving house—using **Google Sheets** as the sole authoritative inventory database and **Google Drive** for ordinary JPEG photographs and manual backups.

---

## 1. Google Drive & Google Sheets Schema

### Drive Folder Layout
```text
MovingInventory/
  Inventory                 (Google Spreadsheet)
  Photographs/
    K1/
      pho_<id>.jpg
    K2/
      pho_<id>.jpg
  Backups/
    Backup_YYYY-MM-DD_HHMMSS/
      Inventory             (spreadsheet copy)
      Photographs/
        K1/
          pho_<id>.jpg
```

### Spreadsheet Worksheets
1. **`Boxes`**: `Box_ID` | `Description` | `Destination` | `Status` | `Updated_At`
2. **`Items`**: `Item_ID` | `Box_ID` | `Description` | `Quantity` | `Notes` | `Updated_At`
3. **`Photos`**: `Photo_ID` | `Box_ID` | `Drive_File_ID` | `File_Name` | `Created_At`

- **Direct Google Sheets edits:** You can edit cells or add new rows directly in the Google Sheets app. If you add a new item row in Google Sheets and leave `Item_ID` and `Updated_At` blank, the PWA automatically generates and writes them back on the next 30-second poll.

---

## 2. One-Time Google Cloud OAuth Setup (~5 Minutes)

Because this PWA has no backend server, it authenticates directly from your Android browser using Google Identity Services:

1. Go to [Google Cloud Console](https://console.cloud.google.com/) and create a new project (e.g., `Moving-Inventory`).
2. Go to **APIs & Services > Library**, and enable both:
   - **Google Drive API**
   - **Google Sheets API**
3. Go to **APIs & Services > OAuth consent screen**:
   - Choose **External** (or Internal if using Google Workspace) and click **Create**.
   - Fill in App name (`Moving Inventory`), User support email, and Developer contact email.
   - On **Scopes**, add `https://www.googleapis.com/auth/drive.file`.
   - On **Test users**, add your own Gmail address and save. *(Leave the app in "Testing" mode—no Google verification is required.)*
4. Go to **APIs & Services > Credentials > Create Credentials > OAuth client ID**:
   - Application type: **Web application**
   - Authorized JavaScript origins: add your GitHub Pages origin, e.g. `https://<your-username>.github.io` (without a trailing slash or repo path).
   - Copy the generated **Client ID** (`...apps.googleusercontent.com`).

---

## 3. Deploying to GitHub Pages

1. Create a new GitHub repository (e.g., `moving-inventory`).
2. Upload all files from this folder (`index.html`, `styles.css`, `manifest.webmanifest`, `sw.js`, `js/`, `icons/`) to the repository root.
   - *(Optional)* You can paste your Client ID into `DEFAULT_GOOGLE_CLIENT_ID` in `js/config.js` before pushing, or paste it directly into the setup screen on your phone.
3. In your GitHub repository, open **Settings > Pages**:
   - Under **Build and deployment**, select **Deploy from a branch**, pick `main` and `/ (root)`, and click **Save**.
4. Wait ~1 minute for GitHub Pages to publish `https://<your-username>.github.io/moving-inventory/`.

---

## 4. Installing on Android

1. Open `https://<your-username>.github.io/moving-inventory/` in **Chrome on Android**.
2. Enter your OAuth Web Client ID (if not already set in `js/config.js`) and tap **Sign in & Connect Google Drive**.
3. Tap Chrome's **three-dot menu (`⋮`) > Add to Home screen / Install app**.

---

## 5. Backup & Recovery Procedure

- **Creating a Backup:** Open the **Settings** tab and tap **Back up now**. The PWA creates a new timestamped folder inside `MovingInventory/Backups/` containing a copy of `Inventory` and copies of all box JPEG photos. Previous backups are never overwritten.
- **Restoring via PWA:** Open **Settings > Restore from a Backup**, choose a backup folder, and tap **Restore Now**.
- **Manual Recovery Without the PWA:** Open Google Drive directly, navigate to `MovingInventory/Backups/Backup_YYYY-MM-DD_HHMMSS/`, and open the `Inventory` Google Sheet and `Photographs/` folders directly in Google Sheets / Google Drive.
