#!/usr/bin/env python3
"""
本機測試用：啟動網頁伺服器，並印出手機可以連的網址與 QR Code。
用法：  python3 serve.py
手機要跟電腦連同一個 Wi-Fi。
"""
import http.server, socketserver, socket, sys, os

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
os.chdir(os.path.dirname(os.path.abspath(__file__)))


def lan_ip():
    """找出這台電腦在區域網路上的 IP"""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(('8.8.8.8', 80))      # 不會真的送封包，只為取得出口網卡
        return s.getsockname()[0]
    except Exception:
        return '127.0.0.1'
    finally:
        s.close()


def show_qr(url):
    try:
        import qrcode
    except ImportError:
        print('  （想要 QR Code 的話：pip install qrcode）\n')
        return
    q = qrcode.QRCode(border=1)
    q.add_data(url)
    q.make(fit=True)
    q.print_ascii(invert=True)


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')   # 改了檔案重整就看得到
        super().end_headers()

    def log_error(self, *a):
        pass            # 錯誤碼交給 log_request 印一行就好，不要同一件事印兩行

    def log_request(self, code='-', size='-'):
        # 只有真的找不到檔案才出聲。favicon 是瀏覽器自己去要的，我們沒放，不算問題。
        if str(code) == '404' and '/favicon.ico' not in self.requestline:
            sys.stderr.write('  找不到檔案：%s\n' % self.requestline)


class Server(socketserver.TCPServer):
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # 瀏覽器習慣先開幾條連線備用、沒用到就關掉，這不是錯誤，
        # 印一整頁 traceback 只會把真正的問題淹掉。
        e = sys.exc_info()[1]
        if isinstance(e, (ConnectionResetError, BrokenPipeError, TimeoutError)):
            return
        super().handle_error(request, client_address)


url = 'http://%s:%d/' % (lan_ip(), PORT)
print('\n' + '=' * 46)
print('  手機瀏覽器開這個網址（要同一個 Wi-Fi）：')
print('\n  ' + url + '\n')
print('=' * 46 + '\n')
show_qr(url)
print('  按 Ctrl+C 停止\n')

with Server(('0.0.0.0', PORT), Handler) as httpd:
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print('\n  已停止\n')
