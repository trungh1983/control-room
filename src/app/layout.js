import "./globals.css";

export const metadata = {
  title: "MyOffice Control Room",
  description: "Theo dõi Coder, Reviewer và trạng thái task.",
};

export default function RootLayout({ children }) {
  return (
    <html lang="vi">
      <body>{children}</body>
    </html>
  );
}
