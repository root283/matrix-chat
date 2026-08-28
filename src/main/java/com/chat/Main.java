package com.chat;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * 开发用静态服务器：仅用于本地预览前端。
 * 实际运行不依赖此程序——前端部署到 GitHub Pages 后，手机直接访问，
 * 电脑无需开机。
 */
@SpringBootApplication
public class Main {
    public static void main(String[] args) {
        SpringApplication.run(Main.class, args);
    }
}
